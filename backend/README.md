# miniAtoms backend (v0)

FastAPI 服务，实现 `docs/API_CONTRACT.md` 中 v0 ⭐ 的三个端点：

- `GET /api/health`
- `POST /api/estimate`
- `POST /api/generate`（SSE 流式，demo 轻量路径：单次 LLM 流式调用直出自包含 `index.html`）

## 目录结构

```
backend/
  app.py            FastAPI 入口（路由 + SSE 组帧）
  config.py         LLM key 读取：env 优先，回落 MetaGPT 的 config2.yaml
  engine/
    demo.py         demo 轻量路径：stream_demo() + clean_html()
    roles.py        production 路径骨架（省钱三件套 + fixed_sop 子类，v0 只需可 import）
  requirements.txt
  .env.example
```

## 本地运行

```powershell
conda activate metagpt
cd F:\users\Sylvia\projects\miniAtoms\backend
pip install -r requirements.txt

# 可选：本地开发不设置也行，会自动回落读取 MetaGPT/config/config2.yaml 里的 key
# $env:MOONSHOT_API_KEY = "sk-xxx"

uvicorn app:app --reload --port 8000
```

## 自测

```powershell
# 健康检查
curl.exe http://127.0.0.1:8000/api/health

# 报价
curl.exe -X POST http://127.0.0.1:8000/api/estimate `
  -H "Content-Type: application/json" `
  -d '{\"prompt\":\"做一个 TODO\",\"workflow\":\"build_mvp\"}'

# 生成（SSE，用 -N 关闭缓冲）
curl.exe -N -X POST http://127.0.0.1:8000/api/generate `
  -H "Content-Type: application/json" `
  -d '{\"prompt\":\"做一个显示 Hello 的页面\",\"stage\":\"demo\"}'
```

## 密钥约束

- 只读环境变量 `MOONSHOT_API_KEY`；未设置时回落读取 `../../MetaGPT/config/config2.yaml`（仅本地开发，绝不写回）。
- 本仓库任何被提交文件都不得出现明文 key，`.env.example` 只留占位符。
