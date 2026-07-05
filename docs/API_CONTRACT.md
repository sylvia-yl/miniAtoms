# miniAtoms API 契约（前后端唯一事实源）

> 维护者：PM（本文件）。**后端 agent 与前端 agent 必须严格遵守本契约。任何一方想改动契约，必须先改本文件并通知 PM，禁止各自私改。**
> 版本：v0（首刀）。带 ⭐ 的是 v0 必须实现并联调通过的；未标的为 v0.1+ 预留，先定义好形状、可留桩。

---

## ⭐ v0.2 多智能体生成契约（2026-07-05 生效 — 覆盖下文 §1 的单阶段 demo 描述；冲突以本节为准）

**决策：** 生成改走 MetaGPT 多智能体 SOP（product→architect→code），单智能体 demo 下线（旧 `stage=demo` 悄悄重定向到多智能体链）。v0 只跑到 **code** 阶段，产物是**带 mock 交互的自包含单文件 HTML**（可点可玩的 mock，不接真实后端；"扎实真实功能"是分层漏斗付费下一步）。

### 请求
```jsonc
{ "prompt": "...", "stage": "code", "app_id": null }   // stage 为“目标阶段” product|architect|code，默认 code
```

### SSE 事件（多阶段）
| event | data 例子 | 说明 |
|---|---|---|
| `stage` | `{"stage":"product","status":"start"}` | 阶段开始（product→architect→code 依次）|
| `artifact` | `{"stage":"product","kind":"prd","data":"# PRD...\n"}` | 阶段产物全文（product=prd / architect=design）|
| `stage` | `{"stage":"architect","status":"done","artifact":{"kind":"design"}}` | 阶段结束 |
| `token` | `{"text":"<!doctype htm","stage":"code"}` | 仅 code(装配HTML) 阶段逐 token；PM/架构为整块产出无 token 流 |
| `ping` | `{"t":1751673600}` | 心跳，阶段间保活防长连接被切；前端忽略、只重置超时 |
| `preview` | `{"html":"<!doctype html>...</html>"}` | 最终唯一自包含单文件 HTML（带 mock 交互），前端 iframe.srcdoc 渲染 |
| `done` | `{"app_id":"app_ab12","stage":"code","credits_used":80}` | 结束；app_id 作续跑锚点 |
| `error` | `{"code":"budget_exceeded","message":"..."}` | code ∈ budget_exceeded / stage_unsupported / timeout / llm_error |

### 末端产物强约束（assemble_html）
生成的单文件 HTML **必须是可交互的 mock**：所有按钮/输入/游戏操作都能在本地即时响应（用内存里的 mock 数据），不依赖任何外部/真实后端；页面须显式标注"Interactive Demo · mock 数据"。真实持久化/后端逻辑属付费下一步，不在本产物内。

### 前端沙箱 + 可玩（强化 §5）
iframe 仍 `sandbox="allow-scripts allow-forms allow-popups"`（**不给 allow-same-origin**；故生成代码不得用 localStorage/sessionStorage，会抛异常）。新增"点击开始"遮罩：用户点击后 `iframe.contentWindow.focus()` 把键盘焦点移进 iframe；父页守卫方向键/空格防滚动并抢回焦点。**多文件→单文件合并是后端职责，前端只收单文件字符串。**

### 其它
- `/api/health` 的 `stage_support` 由 `['demo']` 改为 `['product','architect','code']`。
- 成本：多智能体单次 30s–数分钟、数万级 token；`/api/estimate` 用 `build_mvp=80`，前端 loading 需提前说明"分钟级、比 demo 贵"。`team.invest()` 设预算兜底。

---

## ⭐ v0.1 登录 + 作品库（2026-07-05 生效 — 付费暂不做）

**目标：** 登录页（写死账号 `user` / `123`）→ 登录后可生成作品，并能查看/管理以前生成的作品。付费漏斗暂不做。

### 认证（v0.1 极简）
- 单一写死账号：用户名 `user`，密码 `123`。**不做注册**。
- `POST /api/auth/login` `{username, password}` → `200 {token, user:{id:"user", username:"user"}}`；凭据错误 → `401 {error:{code:"invalid_credentials", message:"..."}}`。
- JWT HS256，密钥读环境变量 `JWT_SECRET`（本地缺省有 dev 兜底值）。之后所有 `/api/apps*` 与 `/api/generate` 带 `Authorization: Bearer <token>`。
- 前端无 token 访问受保护页 → 跳 `/login`。token 存前端（主应用不在 iframe 内，可用 localStorage）。

### 作品持久化（v0.1 用 SQLite）
- **存储：SQLite 文件 `backend/miniatoms.db`**（v0.1 本地零依赖；后续可平滑迁 Postgres——与"自建"方向一致）。`owner` 恒为 `"user"`。
- App 模型：`{id, owner, title, prompt, html, created_at, updated_at}`。
- `GET /api/apps`（Bearer）→ `App[]`（当前用户，按 created_at 倒序；**列表可省略 html 字段**减负，含 id/title/prompt/created_at）。
- `POST /api/apps`（Bearer）`{title, prompt, html}` → `App`（保存一件生成作品）。
- `GET /api/apps/{id}`（Bearer）→ `App`（**含 html**，供预览）。
- `DELETE /api/apps/{id}`（Bearer）→ `{ok:true}`。
- **自动存库：** 前端在一次生成 `done` 后**自动** `POST /api/apps`（title 取 prompt 前 ~20 字），使"生成即进作品库"。

### 前端页面（App Router）
- `/login`：用户名/密码表单 → 登录成功存 token 跳首页。
- `/`（受保护）：生成器（现有多阶段工作台）+ 侧边/下方"我的作品"列表（点击某作品 → 查看）。
- `/app/[id]`（受保护）：查看某件已存作品（iframe 预览其 html + 显示 title/prompt）。
- 未登录访问 `/`、`/app/[id]` → 跳 `/login`；顶部显示当前用户 + 退出登录。

### 付费阶段展示（仅 UI，不实现真功能）
- 前端 Stepper 在 **code 之后**追加 **测试 / 部署** 两个 🔒 锁定阶段（标"付费解锁"），用来展示 §2.5 分层漏斗的收费闸门。
- **纯前端展示**：后端不产出 `test`/`deploy` 这两个 stage 事件、不实现真实测试/部署功能；它们永远处于锁定态，不参与生成流程。

### 改进：产品/架构产物展示（修"PRD 展示效果差"）
- `artifact` 事件的 product(prd)/architect(design) 内容用 **Markdown 渲染**（标题/列表/代码块正常排版），不要再堆成一坨纯文本；product 默认展开、architect 折叠，卡片式布局、留白清晰。

---

## 0. 通用约定

- **Base URL（本地）**：后端 `http://127.0.0.1:8000`，前端 `http://127.0.0.1:3000`。
- 前端通过环境变量 `NEXT_PUBLIC_API_BASE`（默认 `http://127.0.0.1:8000`）访问后端。
- **CORS**：后端必须允许来源 `http://localhost:3000`、`http://127.0.0.1:3000`，以及对外隧道域名（v0 用 `allow_origins=["*"]` 简化，但**必须允许**）。
- **内容类型**：普通接口 `application/json`；`/api/generate` 为 `text/event-stream`（SSE）。
- **鉴权**：`Authorization: Bearer <JWT>`。⭐**v0 的 `/api/generate` 允许匿名调用**（无 token 也能生成，方便演示）；`/api/apps` 与 `/api/auth` 为 v0.1。
- **错误响应（非 SSE）**：HTTP 4xx/5xx + `{"error": {"code": "string", "message": "string"}}`。
- **时间**：ISO 8601 UTC 字符串。
- **金额**：`credits` 为整数（1 credit = 内部计价单位；v0 直接返回估算值，不真实扣费）。

---

## 1. ⭐ POST `/api/generate` —— 核心生成接口（SSE 流式）

前端把用户提示词发来，后端调 MetaGPT 引擎流式返回。v0 只需跑通 **demo 轻量路径**（单次 LLM 调用直出自包含 HTML）。

### 请求
```
POST /api/generate
Content-Type: application/json
```
```jsonc
{
  "prompt": "做一个待办事项 App，带添加/删除/勾选完成",   // 必填，用户自然语言需求
  "stage": "demo",        // ⭐v0 固定 "demo"。可选值: demo|product|architect|code|test|deploy
  "app_id": null          // 可选；续跑已有作品时带上（v0 可忽略）
}
```

### 响应：`Content-Type: text/event-stream`
标准 SSE 帧：每帧 `event: <类型>\n` + `data: <JSON>\n\n`。**后端必须按行 flush，禁止缓冲**。

事件类型（后端必须按此顺序/语义发送）：

| event | data (JSON) | 说明 |
|---|---|---|
| `stage`  | `{"stage":"demo","status":"start"}` | ⭐ 阶段开始 |
| `token`  | `{"text":"<!doctype htm"}` | ⭐ 增量文本片段（HTML 逐 token）。前端累加。 |
| `preview`| `{"html":"<完整 self-contained HTML>"}` | ⭐ 生成结束时，后端发一帧**清洗后的完整 HTML**（已剥离 ```` ``` ```` 围栏，只含 `<!doctype html>…</html>`）。前端用它塞进 iframe。 |
| `stage`  | `{"stage":"demo","status":"done","artifact":{"kind":"html"}}` | ⭐ 阶段结束 |
| `done`   | `{"app_id":null,"stage":"demo","credits_used":0}` | ⭐ 全部结束，前端可关闭连接 |
| `error`  | `{"code":"llm_error","message":"..."}` | 出错；发送后结束流 |

前端消费约定：
- 收到 `token` → 累加到"实时输出"文本区（可选展示原始流）。
- 收到 `preview` → 用 `iframe.srcdoc = html` 渲染（sandbox 见 §5）。若后端未单独发 `preview`，前端回退用累加的 token 文本作为 HTML。
- 收到 `done`/`error` → 结束。

### 后端实现要点（约束）
- demo 路径：**不 hire 完整团队、不跑全 SOP**，用 MetaGPT 的 LLM provider 做一次流式 `aask`，system prompt 强约束：
  > 只输出一个自包含单文件 `index.html`，内联所有 CSS/JS，不使用外部资源，不使用 Markdown 代码围栏。
- 服务端清洗：剥离 ```` ```html ```` / ```` ``` ```` 围栏，截取 `<!doctype html>` 到 `</html>`。
- **密钥**：读 `MOONSHOT_API_KEY` 环境变量；本地开发若未设置，回落到 MetaGPT 既有 `config2.yaml`（已含 key，仅本地）。**任何情况下不得把 key 写入 miniAtoms 仓库**。

---

## 2. ⭐ POST `/api/estimate` —— 开工前报价

前端在用户点"生成"前可先拿报价展示（v0 可返回固定映射，不接真实 token 预估）。

### 请求
```jsonc
{ "prompt": "……", "workflow": "demo" }   // workflow: demo|build_mvp|deploy|fix_bug
```
### 响应 `200`
```jsonc
{
  "workflow": "demo",
  "credits": 0,                       // demo 免费引流
  "breakdown": [ {"item":"llm","credits":0} ]
}
```
v0 固定映射：`demo=0, build_mvp=80, deploy=20, fix_bug=15`。

---

## 3. `/api/apps` —— 作品 CRUD（v0.1，先定义形状）

App 资源模型：
```jsonc
{
  "id": "uuid",
  "owner": "user-id-or-null",
  "title": "待办事项 App",
  "prompt": "……",
  "html": "<!doctype html>…",
  "cover_url": null,
  "is_published": false,
  "created_at": "2026-07-05T00:00:00Z",
  "updated_at": "2026-07-05T00:00:00Z"
}
```

| 端点 | 方法 | 请求体 | 响应 | 鉴权 |
|---|---|---|---|---|
| `/api/apps` | GET | — | `App[]`（当前用户的作品） | Bearer |
| `/api/apps` | POST | `{title, prompt, html}` | `App` | Bearer |
| `/api/apps/{id}` | GET | — | `App`（已发布则公开，否则仅 owner） | 可选 |
| `/api/apps/{id}` | PATCH | `{title?, html?, is_published?}` | `App` | Bearer(owner) |
| `/api/apps/{id}` | DELETE | — | `{ "ok": true }` | Bearer(owner) |

owner 隔离等价于原 Supabase RLS 的 `owner_all` / `public_read_published`。

---

## 4. `/api/auth` —— 认证（v0.1，后端自写 JWT）

| 端点 | 方法 | 请求体 | 响应 |
|---|---|---|---|
| `/api/auth/register` | POST | `{email, password}` | `{token, user:{id,email}}` |
| `/api/auth/login` | POST | `{email, password}` | `{token, user:{id,email}}` |

JWT HS256，密钥读环境变量 `JWT_SECRET`。

---

## 5. 前端沙箱渲染约束（安全，v0 必须遵守）

预览用 `iframe`：
```html
<iframe
  srcdoc={html}
  sandbox="allow-scripts allow-forms allow-popups"   <!-- 【不给】 allow-same-origin -->
/>
```
- 不得给 `allow-same-origin`，防止生成代码访问父页面/同源资源。
- 建议叠加 CSP。

---

## 6. ⭐ v0 联调验收标准（DoD）

1. 后端 `uvicorn` 起在 `:8000`，`GET /api/health` 返回 `{"status":"ok"}`。
2. `curl -N -X POST /api/generate` 能看到 `event: token` 持续流出，最后一帧 `event: done`。
3. 前端 `:3000` 首页输入提示词 → 点生成 → 实时看到输出 → iframe 渲染出可交互页面。
4. 全程 key 不出现在 miniAtoms 仓库任何被提交文件里。
5. `GET /api/health`、`POST /api/estimate` 正常。

---

## 7. 健康检查（⭐ v0）

`GET /api/health` → `200 {"status":"ok","engine":"metagpt","stage_support":["demo"]}`
（前端启动时可 ping，用于显示"后端在线"。）

---

## 变更记录
- 2026-07-05 v0：PM 初版，定义 generate(SSE)/estimate/apps/auth/health，v0 聚焦 demo 路径闭环。
