"""
production 路径：MetaGPT 多智能体混合链（API_CONTRACT.md ⭐v0.2 多智能体生成契约）。

链路（全部子类/包装，**不改 MetaGPT 上游源码**）：
  CostSavingProductManager(WritePRD)
    → CostSavingArchitect(WriteDesign)
      → assemble_html(末端一次 LLM 直出自包含单文件 HTML)

关键工程约束：
  - 显式构造并注入 metagpt Config/Context（api_key/base_url/model 来自 backend.config），
    **绝不让 metagpt 去读它自己的 config2.yaml**（env 优先，单一事实源）。
  - Team(use_mgx=False)：否则 MGXEnv 要 TeamLeader 中转，本链无 TeamLeader 会 None 崩。
  - **绝不调 team.run()/generate_repo**：它们内部有 @serialize_decorator/asyncio.run，
    在 FastAPI 事件循环里再 asyncio.run 会 RuntimeError。改为自建 StageRunner：
    循环 `await team.env.run()`，用 env.history.get_by_action + seen 幂等判定阶段边界。
"""
from __future__ import annotations

import asyncio
import logging
import time
import uuid
from pathlib import Path
from typing import Callable, Optional

from openai import AsyncOpenAI

from metagpt.actions.write_prd import WritePRD
from metagpt.config2 import Config
from metagpt.context import Context
from metagpt.team import Team
from metagpt.utils.common import NoMoneyException

from config import BACKEND_DIR, get_llm_config
from engine.demo import clean_html
from engine.roles import CostSavingArchitect, CostSavingProductManager

logger = logging.getLogger("miniatoms.production")

# 每个 env.run 步骤的硬超时。摘除 PM 后 architect 只对 1 份 PRD 出一次设计（含 mermaid
# 等多次 LLM 子调用），Moonshot 下约 2-4 分钟，给足余量同时能兜住真正卡死。
PER_STEP_TIMEOUT = 360.0
# assemble_html 流式整体软超时。
ASSEMBLE_TIMEOUT = 300.0
# architect 轻量设计步（一次 LLM 调用）软超时。
ARCHITECT_DESIGN_TIMEOUT = 180.0
# StageRunner 最大轮次兜底（PM: PrepareDocuments→WritePRD 两步，Architect: WriteDesign 一步）。
MAX_ROUNDS = 6
# 阶段间心跳间隔（秒），防长连接被中间层切断。
HEARTBEAT_SECONDS = 10.0
# 喂给末端装配的 PRD/Design 摘要上限，防结构化 JSON 撑爆上下文。
_ARTIFACT_TRIM = 6000

# 各阶段绑定的 Action / 语义名 / artifact kind。
# 仅 product 阶段走 MetaGPT（PM 的 WritePRD）；architect 阶段改由 design_lightweight
# 直出对齐单文件的轻量设计（见下），不再走 MetaGPT WriteDesign。
_STAGE_SPECS = [
    (WritePRD, "product", "prd"),
]

OnEvent = Callable[[str, dict], None]

# ---------------------------------------------------------------------------
# 末端装配：强化 mock 交互约束的 system prompt
# ---------------------------------------------------------------------------
ASSEMBLE_SYSTEM_PROMPT = (
    "你是一个前端代码生成器，负责把产品需求（PRD）与系统设计（Design）落地成一个"
    "**可交互的前端 Demo**。严格遵守以下约束：\n"
    "1. 只输出一个自包含的单文件 index.html：把所有 CSS 和 JS 全部内联在这一个 HTML 里，"
    "不引用任何外部资源（不要 CDN、外部字体、外部图片 URL、外部脚本）。\n"
    "2. 直接输出 HTML 源码本身，不要使用 Markdown 代码围栏（不要出现 ``` 或 ```html），"
    "不要输出任何解释文字。第一行必须是 <!doctype html>，最后一行必须是 </html>。\n"
    "3. **所有按钮、输入框、表单、游戏操作都必须真正可玩可点**：用页面内 JavaScript 里的"
    "内存 mock 数据即时响应用户操作（增删改查、状态切换、计分等都在前端内存里完成）。"
    "不得依赖任何真实/外部后端、不得发起网络请求（fetch/XHR/WebSocket 一律禁止）。\n"
    "4. **禁止使用 localStorage / sessionStorage / IndexedDB / cookie**：预览运行在无 "
    "allow-same-origin 的 iframe sandbox 中，访问这些存储会抛异常导致白屏。状态只放在 JS 内存变量里。\n"
    "5. 页面上必须有一处显式标注文案：\"Interactive Demo · mock 数据\"，让用户知道这是 mock 演示。\n"
    "6. 页面要有基本的现代样式（布局、配色、间距），保证不是白屏、开箱即用、真的能点能玩。\n"
    "7. 【游戏/实时交互务必遵守】若存在“已固定内容 + 当前活动物体”（如俄罗斯方块的落定方块与"
    "正在下落的方块、贪吃蛇的身体与头），**每次渲染都必须把两者合成显示**：渲染时基于棋盘/网格的"
    "副本叠加当前活动物体，保证正在移动/下落的物体**始终可见**（这是最常见的致命 bug：只画了已固定"
    "内容，活动物体全程隐形）。\n"
    "8. **移动/旋转操作（左移/右移/旋转）绝不能让物体“落定/锁定”并生成新物体**；只有当**向下**移动"
    "发生碰撞时，才把当前物体写入棋盘、消行、并生成下一个物体。\n"
    "9. 每次移动或旋转前先做碰撞/越界检测：越界或与已固定内容重叠则**取消本次移动/旋转**（保持原位），"
    "不要直接改坏状态。"
)


def _gen_app_id() -> str:
    return "app_" + uuid.uuid4().hex[:8]


def _checkpoint_dir(app_id: str) -> Path:
    """按 app_id 隔离的 serialize 检查点根目录，防并发串档。"""
    path = BACKEND_DIR / ".checkpoints" / app_id
    path.mkdir(parents=True, exist_ok=True)
    return path


def build_team(app_id: str) -> tuple[Team, Context]:
    """显式注入 LLM 配置构造 Team，绝不让 metagpt 读自己的 config2.yaml。"""
    cfg = get_llm_config()
    llm_config = {
        "api_type": "moonshot",  # Moonshot 走 openai_api provider（已注册 LLMType.MOONSHOT）
        "api_key": cfg.api_key,
        "base_url": cfg.base_url,
        "model": cfg.model,
    }
    # from_llm_config 只 merge os.environ + 我们的 llm 段，不会去读 config2.yaml。
    config = Config.from_llm_config(llm_config)
    # Moonshot 对「一整块严格 JSON」的 ActionNode 输出很不稳（WriteDesign 里含 mermaid
    # 类图，特殊字符反复破坏 JSON，json schema 下 6 次重试仍解析失败）。改用 markdown
    # schema：ActionNode 按 markdown 代码块逐字段解析，不受 JSON 转义困扰，稳得多。
    config.prompt_schema = "markdown"
    # 再叠加 repair_llm_output 兜底修复偶发破损输出。
    config.repair_llm_output = True
    ctx = Context(config=config)

    # use_mgx=False：用普通 Environment，不进 MGXEnv（无 TeamLeader 会崩）。
    team = Team(context=ctx, use_mgx=False)
    # 只 hire PM 做 product 阶段（已验证 ~74s）；architect 改为对齐单文件的 design_lightweight，
    # 不再 hire MetaGPT Architect（其 WriteDesign 为 React/Vite 全栈做设计、Moonshot 下十分钟超时）。
    team.hire([CostSavingProductManager()])
    # 预算兜底：结构上已阻断失控循环，正常单链约 $0.5-0.9，设 2.0 留余量，
    # 只在真异常时触发 NoMoneyException → error{budget_exceeded}。
    team.invest(2.0)
    return team, ctx


def _read_artifact_text(msgs: list) -> str:
    """从阶段消息还原「产物全文」。

    WritePRD/WriteDesign 在 fixed_sop 下返回的 AIMessage.content 只是「PRD is
    completed. <文件名>」这类摘要，真正的全文写在 repo 的 docs/*.json 里。这里从
    instruct_content 拿到落盘文件路径并读回全文；读不到再回退 message.content。
    """
    if not msgs:
        return ""
    msg = msgs[-1]
    filenames: list[str] = []
    ic = getattr(msg, "instruct_content", None)
    if ic is not None:
        for attr in (
            "changed_prd_filenames",
            "prd_filenames",
            "changed_system_design_filenames",
            "system_design_filenames",
        ):
            vals = getattr(ic, attr, None)
            if vals:
                for v in vals:
                    if v and v not in filenames:
                        filenames.append(v)
    texts: list[str] = []
    for f in filenames:
        try:
            texts.append(Path(f).read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001 - 读不到就跳过，用其它来源兜底
            logger.warning("读取产物文件失败: %s", f)
    if texts:
        return "\n\n".join(texts)
    return getattr(msg, "content", "") or ""


def _trim(text: str, limit: int = _ARTIFACT_TRIM) -> str:
    if not text:
        return "(无)"
    text = text.strip()
    if len(text) <= limit:
        return text
    return text[:limit] + "\n...(已截断)"


def _find_role(team: Team, role_cls) -> Optional[str]:
    """按类型在 env 中定位角色名。"""
    for name, role in team.env.roles.items():
        if isinstance(role, role_cls):
            return name
    return None


ARCHITECT_SYSTEM_PROMPT = (
    "你是前端架构师。基于用户需求和产品 PRD，为一个**单文件、纯原生 HTML/CSS/JavaScript**"
    "（**不用任何框架/构建工具/后端**：不要 React/Vue/Vite/Node/数据库/CDN）的**可交互 mock 应用**"
    "产出简明技术设计。要求：\n"
    "1. 数据模型 / 运行时状态结构（全部放在 JS 内存变量里）。\n"
    "2. 核心模块与关键函数（各自职责、输入输出）。\n"
    "3. **关键算法要写清楚**——若是游戏/有实时交互，务必明确：网格/棋盘的数据表示与坐标系、"
    "碰撞检测、物体的移动与旋转怎么算（如旋转矩阵/形状矩阵变换）、主循环与**每一帧如何把当前"
    "活动状态（正在移动/下落的物体）也一并渲染出来**、计分与结束判定。\n"
    "4. 交互清单：每个按钮/按键/操作分别触发什么状态变化。\n"
    "只写设计、用简洁中文 Markdown，不要写完整代码，篇幅控制在合理长度。"
)


async def design_lightweight(prd_text: str, prompt: str, on_event: OnEvent) -> str:
    """architect 阶段：一次快速 LLM 调用产出对齐单文件 mock 的简明设计。

    替代 MetaGPT 的 WriteDesign（后者为 React/Vite 全栈做重量级设计、Moonshot 下单步动辄
    十分钟超时，且与「单文件 mock」目标错配）。产出作为 architect 阶段 artifact，喂给
    末端 assemble_html，帮助它把交互/算法想清楚（正是治「活动物体不渲染/旋转是假的」逻辑病的关键）。
    """
    on_event("stage", {"stage": "architect", "status": "start"})
    cfg = get_llm_config()
    client = AsyncOpenAI(api_key=cfg.api_key, base_url=cfg.base_url)
    user_content = (
        f"原始需求：\n{prompt}\n\n"
        f"【产品 PRD 关键要点】\n{_trim(prd_text)}\n\n"
        "请产出上述约束下的单文件原生应用技术设计。"
    )
    resp = await client.chat.completions.create(
        model=cfg.model,
        messages=[
            {"role": "system", "content": ARCHITECT_SYSTEM_PROMPT},
            {"role": "user", "content": user_content},
        ],
        temperature=0.3,
        max_tokens=2048,
    )
    design_text = (resp.choices[0].message.content or "").strip()
    on_event(
        "stage",
        {"stage": "architect", "status": "done", "artifact": {"kind": "design"}},
    )
    on_event("artifact", {"stage": "architect", "kind": "design", "data": design_text})
    return design_text


async def assemble_html(
    prd_text: str, design_text: str, prompt: str, on_event: OnEvent
) -> str:
    """末端一次 LLM 直出自包含单文件 HTML，逐 token 发 on_event('token', stage='code')。"""
    cfg = get_llm_config()
    client = AsyncOpenAI(api_key=cfg.api_key, base_url=cfg.base_url)
    user_content = (
        f"原始需求：\n{prompt}\n\n"
        f"【PRD 关键要点】\n{_trim(prd_text)}\n\n"
        f"【系统设计关键要点】\n{_trim(design_text)}\n\n"
        "请据此生成前述约束下的可交互 mock Demo 单文件 index.html。"
    )
    stream = await client.chat.completions.create(
        model=cfg.model,
        messages=[
            {"role": "system", "content": ASSEMBLE_SYSTEM_PROMPT},
            {"role": "user", "content": user_content},
        ],
        stream=True,
        temperature=0.3,
        max_tokens=8192,
    )
    full_text = ""
    async for chunk in stream:
        if not chunk.choices:
            continue
        delta = chunk.choices[0].delta
        text = getattr(delta, "content", None)
        if text:
            full_text += text
            on_event("token", {"text": text, "stage": "code"})
    return clean_html(full_text)


async def _run_stage_chain(
    team: Team, prompt: str, on_event: OnEvent, stg_root: Path
) -> dict:
    """自建 StageRunner：驱动 env.run，幂等判定 product/architect 阶段边界。

    返回 {stage_name: 产物全文}。

    ⚠️ 关键稳定性处理：CostSavingProductManager 走 fixed_sop 时 _watch 了
    PrepareDocuments，会「观察到自己产出的 PrepareDocuments 消息 → 再次反应」形成
    自触发循环，每轮再生一份新 PRD；而 Architect 只要观察到新 WritePRD 就会对**全部**
    PRD 重新出一遍设计。二者叠加会在多轮里指数级膨胀（实测跑飞到几十次设计、数美元）。
    因此 product 一旦落定，立刻把 PM 从 env 摘除，让 architect 只对这 1 份 PRD 出一次
    设计，成本/时延都有界。
    """
    team.run_project(idea=prompt)  # 只发布需求，不跑内部 run()
    artifacts: dict = {}
    seen: set = set()

    for _ in range(MAX_ROUNDS):
        if team.env.is_idle:
            break
        team._check_balance()  # 超支即 NoMoneyException（我们绕过了 team.run 的自动检查）
        await asyncio.wait_for(team.env.run(), timeout=PER_STEP_TIMEOUT)

        # 一步可能推进多角色，逐 spec 用 seen 幂等判定，命中即发 stage/artifact。
        for action_cls, stage_name, kind in _STAGE_SPECS:
            if stage_name in seen:
                continue
            msgs = team.env.history.get_by_action(action_cls)
            if not msgs:
                continue
            on_event("stage", {"stage": stage_name, "status": "start"})
            text = _read_artifact_text(msgs)
            artifacts[stage_name] = text
            seen.add(stage_name)
            on_event(
                "stage",
                {"stage": stage_name, "status": "done", "artifact": {"kind": kind}},
            )
            on_event("artifact", {"stage": stage_name, "kind": kind, "data": text})
            try:
                team.serialize(stg_root / "stage")  # 按 app_id 隔离的检查点
            except Exception:  # noqa: BLE001 - 检查点失败不该中断主链
                logger.exception("serialize 检查点失败")

            # product 落定 → 摘除 PM，阻断其自触发再生 PRD 的失控循环。
            if stage_name == "product":
                pm_name = _find_role(team, CostSavingProductManager)
                if pm_name:
                    team.env.roles.pop(pm_name, None)
                    logger.info("product 已产出，摘除 PM(%s) 阻断 PRD 增殖", pm_name)

        if all(name in seen for _, name, _ in _STAGE_SPECS):
            break

    return artifacts


async def run_multiagent(
    prompt: str, on_event: OnEvent, app_id: Optional[str] = None
) -> str:
    """跑通完整混合链，把事件通过 on_event 推给生产者队列。

    事件序列（契约 ⭐v0.2）：
      stage(product,start) → stage(product,done) → artifact(product)
      stage(architect,start) → stage(architect,done) → artifact(architect)
      stage(code,start) → token* → preview → stage(code,done) → done
    出错发 error{code} 并结束。心跳 ping 由后台任务穿插。
    """
    app_id = app_id or _gen_app_id()
    stg_root = _checkpoint_dir(app_id)

    # 后台心跳：阶段/LLM 长调用期间定期发 ping 保活。
    async def _heartbeat() -> None:
        try:
            while True:
                await asyncio.sleep(HEARTBEAT_SECONDS)
                on_event("ping", {"t": int(time.time())})
        except asyncio.CancelledError:
            return

    hb_task = asyncio.create_task(_heartbeat())
    try:
        team, _ctx = build_team(app_id)

        # ---- product 阶段（MetaGPT PM）----
        artifacts = await _run_stage_chain(team, prompt, on_event, stg_root)
        prd_text = artifacts.get("product", "")

        # ---- architect 阶段：对齐单文件 mock 的轻量设计（替代 MetaGPT 重量级 WriteDesign）----
        design_text = await asyncio.wait_for(
            design_lightweight(prd_text, prompt, on_event),
            timeout=ARCHITECT_DESIGN_TIMEOUT,
        )

        # ---- code 阶段：末端装配自包含单文件 HTML ----
        on_event("stage", {"stage": "code", "status": "start"})
        html = await asyncio.wait_for(
            assemble_html(prd_text, design_text, prompt, on_event),
            timeout=ASSEMBLE_TIMEOUT,
        )
        on_event("preview", {"html": html})
        on_event(
            "stage",
            {"stage": "code", "status": "done", "artifact": {"kind": "html"}},
        )
        on_event(
            "done", {"app_id": app_id, "stage": "code", "credits_used": 80}
        )
    except NoMoneyException as exc:
        logger.warning("预算不足: %s", exc)
        on_event(
            "error",
            {"code": "budget_exceeded", "message": f"预算不足，已终止：{exc}"},
        )
    except (asyncio.TimeoutError, TimeoutError) as exc:
        logger.warning("多智能体链超时: %s", exc)
        on_event("error", {"code": "timeout", "message": "生成超时，请重试或简化需求"})
    except Exception as exc:  # noqa: BLE001 - 兜底转 error 帧
        logger.exception("run_multiagent 失败")
        on_event("error", {"code": "llm_error", "message": str(exc)})
    finally:
        hb_task.cancel()
        try:
            await hb_task
        except Exception:  # noqa: BLE001
            pass
    return app_id
