# miniAtoms

自建的「迷你 Atoms」：**一句话 → 生成一个可运行的 Web App**。前后端分离，后端用 [MetaGPT](https://github.com/geekan/MetaGPT) 多智能体链做生成引擎，前端用 Next.js 通过 SSE 实时预览产物。

```
用户输入一句话  →  产品经理(PRD)  →  架构师(轻量设计)  →  代码装配(单文件 HTML)  →  iframe 实时预览
                     └──────────── 后端 FastAPI + MetaGPT ────────────┘        └── 前端 Next.js ──┘
```

- **后端 `backend/`**：Python + FastAPI，进程内 `import` 复用 MetaGPT 作生成引擎（不改上游源码，走**子类 + 实例化覆盖**）。产物为**自包含单文件 `index.html`**（内联 CSS/JS、纯前端 mock、可交互）。
- **前端 `web/`**：TypeScript + Next.js（App Router），通过 HTTP + **SSE** 打后端 `/api/generate`，逐 token 流式渲染并用 `iframe` 沙箱实时预览。
- **通信契约**：见 [`docs/API_CONTRACT.md`](docs/API_CONTRACT.md) —— 前后端唯一事实源。

---

## 目录结构

```
miniAtoms/
├── backend/                FastAPI 后端（生成引擎）
│   ├── app.py              入口：路由 + SSE 组帧 + CORS + 限流
│   ├── config.py           LLM 配置读取（env 优先，回落 MetaGPT config2.yaml）
│   ├── auth.py             登录 + JWT 鉴权（写死账号）
│   ├── store.py            作品库（SQLite 持久化）
│   ├── _bootstrap.py       极简 .env 加载器（无第三方依赖）
│   ├── engine/
│   │   ├── production.py   MetaGPT 多智能体混合链（product→architect→code）
│   │   ├── roles.py        省钱角色子类（CostSavingProductManager / Architect）
│   │   └── demo.py         HTML 清洗工具（clean_html）
│   ├── requirements.txt
│   └── .env.example
├── web/                    Next.js 前端
│   ├── app/                App Router 页面
│   ├── components/         UI 组件
│   ├── lib/                API 客户端 / SSE 解析
│   ├── package.json
│   └── .env.example
├── docs/
│   └── API_CONTRACT.md     前后端接口契约（v0 唯一事实源）
└── README.md               本文件
```

---

## 技术栈与依赖

| 层 | 技术 | 版本（开发环境） |
|----|------|------------------|
| 后端语言 | Python | **3.11** |
| 后端框架 | FastAPI + Uvicorn + sse-starlette | 见 `backend/requirements.txt` |
| 生成引擎 | **MetaGPT** | **1.0.0**（源码可编辑安装，见下） |
| LLM | Moonshot / Kimi（OpenAI 兼容协议） | `moonshot-v1-32k` |
| 前端框架 | Next.js（App Router, Turbopack） | **16.2.10** |
| 前端语言 | TypeScript + React | 5 / 19 |
| 运行时 | Node.js / npm | **22.16** / **10.9** |

### 前置要求（Prerequisites）

1. **Python 3.11**（推荐用 conda 建独立环境）。
2. **MetaGPT**——本项目的生成引擎，**必须能被 `import`**。本项目直接调用了 MetaGPT 的内部 API（`Team(use_mgx=False)`、`Config.from_llm_config`、`WritePRD`、`team.env.run` 等），因此**推荐从 GitHub 源码安装以对齐 API**（开发时用的是源码可编辑安装的 `1.0.0`）。见下面「安装 MetaGPT」。
3. **Node.js ≥ 20**（开发用 22.16）。
4. **一个 Moonshot（Kimi）API Key** —— 在 <https://platform.moonshot.cn> 申请。

---

## 快速开始

### 0. 克隆代码

```bash
git clone <your-repo-url> miniAtoms
cd miniAtoms
```

### 1. 安装 MetaGPT（生成引擎，必需）

`backend/requirements.txt` 里已列了 `metagpt`，`pip install -r` 会尝试从 PyPI 拉取。但由于本项目用到 MetaGPT 内部 API，**若 PyPI 版本与代码不兼容，请改用源码安装**（与开发环境一致）：

```bash
# 在 miniAtoms 的上一级目录克隆 MetaGPT（让它与 miniAtoms 平级）
cd ..
git clone https://github.com/geekan/MetaGPT.git
cd MetaGPT
pip install -e .          # 可编辑安装
cd ../miniAtoms
```

> 为什么建议平级放置：`backend/config.py` 在**未设置**环境变量 key 时，会回落读取 `../../MetaGPT/config/config2.yaml` 里的 LLM 配置。若你按下一步用环境变量提供 key（推荐），则 MetaGPT 只需**能 import** 即可，放哪都行。

### 2. 后端

```bash
cd backend

# 建议用 conda 独立环境（Python 3.11）
conda create -n metagpt python=3.11 -y
conda activate metagpt

pip install -r requirements.txt        # FastAPI / uvicorn / sse-starlette / metagpt 等
```

配置环境变量：复制 `.env.example` 为 `.env` 并填入你的值。

```bash
cp .env.example .env
```

`backend/.env` 关键字段：

```ini
# 【必填】Moonshot / Kimi API Key（推荐用它，而非回落读 MetaGPT config2.yaml）
MOONSHOT_API_KEY=sk-你的key

# 【必填】JWT 签名密钥（随机长字符串，务必保密；泄露=可伪造任意登录）
JWT_SECRET=用一段密码学随机串

# 【可选】登录密码（对应写死账号 user，默认见 auth.py）
DEMO_PASSWORD=改成你自己的复杂密码

# 【可选】CORS 白名单（逗号分隔）；起隧道演示时追加前端域名
ALLOWED_ORIGINS=http://localhost:3000,http://127.0.0.1:3000
# 【可选】CORS 正则白名单（放行动态隧道域名，如 Cloudflare 快速隧道）
ALLOWED_ORIGIN_REGEX=https://.*\.trycloudflare\.com

# 【可选】/api/generate 每用户限流（保护 LLM 额度）
GENERATE_RATE_MAX=5
GENERATE_RATE_WINDOW=600
```

启动后端：

```bash
uvicorn app:app --reload --port 8000
# 健康检查：curl http://127.0.0.1:8000/api/health
# 期望：{"status":"ok","engine":"metagpt","stage_support":["product","architect","code"]}
```

> **踩坑提示**：若 `conda activate metagpt` 在你的 shell（尤其是脚本/后台任务/非交互 shell）里不生效，`uvicorn` 会跑到错误的 Python 环境、报 `ModuleNotFoundError: sse_starlette`。此时直接用该环境解释器的绝对路径启动：
> ```bash
> # Windows 例
> C:\Miniconda3\envs\metagpt\python.exe -m uvicorn app:app --port 8000
> ```

### 3. 前端（另开一个终端）

```bash
cd web
npm install

# 配置后端地址
cp .env.example .env.local
# web/.env.local 内容（默认即可）：
#   NEXT_PUBLIC_API_BASE=http://127.0.0.1:8000

npm run dev        # 打开 http://localhost:3000
```

### 4. 登录使用

前端打开 <http://localhost:3000>，用写死账号登录：

- 用户名：`user`
- 密码：`backend/.env` 里的 `DEMO_PASSWORD`（未设置时用 `auth.py` 中的默认值）

然后输入一句话（例如「做一个待办清单」），即可看到多智能体链逐阶段流式生成、iframe 实时预览。

---

## 环境变量总览

| 文件 | 变量 | 必填 | 说明 |
|------|------|:----:|------|
| `backend/.env` | `MOONSHOT_API_KEY` | ✅ | Moonshot/Kimi key；不填则回落读 `../../MetaGPT/config/config2.yaml` |
| `backend/.env` | `JWT_SECRET` | ✅ | JWT 签名密钥，务必保密 |
| `backend/.env` | `DEMO_PASSWORD` | ⬜ | 登录密码（账号写死为 `user`） |
| `backend/.env` | `ALLOWED_ORIGINS` | ⬜ | CORS 白名单，默认仅本地 |
| `backend/.env` | `ALLOWED_ORIGIN_REGEX` | ⬜ | CORS 正则白名单（放行隧道域名） |
| `backend/.env` | `MOONSHOT_MODEL` / `MOONSHOT_BASE_URL` | ⬜ | 覆盖默认模型/端点 |
| `backend/.env` | `GENERATE_RATE_MAX` / `GENERATE_RATE_WINDOW` | ⬜ | 生成限流 |
| `web/.env.local` | `NEXT_PUBLIC_API_BASE` | ✅ | 后端地址，默认 `http://127.0.0.1:8000` |

> **硬约束：密钥绝不进仓库。** `.gitignore` 已忽略 `.env` / `.env.local` / `*.key` / `backend/miniatoms.db`，仓库仅保留 `.env.example` 占位。

---

## API 端点

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/health` | 健康检查 |
| POST | `/api/estimate` | 报价（固定映射） |
| POST | `/api/generate` | **SSE 流式**多智能体生成（需登录） |
| POST | `/api/auth/login` | 登录，签发 JWT |
| GET/POST | `/api/apps` | 作品库列表 / 保存（需登录） |
| GET/DELETE | `/api/apps/{id}` | 作品详情 / 删除（需登录） |

详见 [`docs/API_CONTRACT.md`](docs/API_CONTRACT.md)。

---

## 常见问题（Troubleshooting）

- **`ModuleNotFoundError: No module named 'sse_starlette'`（或 metagpt）**
  多半是 `uvicorn` 跑在了错误的 Python 环境里。先确认 `conda activate metagpt` 生效；
  若在**非交互 shell / 脚本 / 后台任务**里 `conda activate` 不生效，直接用该环境的解释器绝对路径启动：
  ```bash
  <conda>/envs/metagpt/python -m uvicorn app:app --port 8000
  # Windows 例：C:\Miniconda3\envs\metagpt\python.exe -m uvicorn app:app --port 8000
  ```

- **`未找到可用的 Moonshot API key`**
  说明既没设 `MOONSHOT_API_KEY`，也没找到 `../../MetaGPT/config/config2.yaml` 里的 `llm.api_key`。
  推荐直接在 `backend/.env` 配 `MOONSHOT_API_KEY`。

- **前端报 CORS 错误**
  把前端实际访问域名加进 `backend/.env` 的 `ALLOWED_ORIGINS`（或用 `ALLOWED_ORIGIN_REGEX`），改完**重启 uvicorn**。

- **生成很慢 / 超时**
  多智能体链单次约 2–4 分钟、成本约 $0.5–0.9；`production.py` 里有分步超时与预算兜底（`team.invest(2.0)`）。简化需求或重试即可。

---

## 安全与约束

- 密钥只进环境变量 / `.env`（已被 `.gitignore` 忽略），**绝不提交明文 key**。
- `/api/generate` 强制登录（Bearer JWT）+ 按用户滑动窗口限流，防止被扫到接口匿名刷额度。
- 预览产物运行在**无 `allow-same-origin` 的 iframe sandbox** 中，禁网络请求 / 禁本地存储，产物为纯前端 mock。
