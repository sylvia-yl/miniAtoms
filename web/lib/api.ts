/**
 * miniAtoms 前端 API 客户端
 * 严格对照 docs/API_CONTRACT.md 实现。
 *
 * 后端地址：process.env.NEXT_PUBLIC_API_BASE，默认 http://127.0.0.1:8000
 */

import { authHeaders } from "./auth";

export const API_BASE =
  process.env.NEXT_PUBLIC_API_BASE || "http://127.0.0.1:8000";

// ---------- 类型定义（§1 §2 §7） ----------

export type Stage =
  | "demo"
  | "product"
  | "architect"
  | "code"
  | "test"
  | "deploy";

export interface StageEventData {
  stage: Stage;
  status: "start" | "done";
  artifact?: { kind: string };
}

export interface TokenEventData {
  text: string;
  stage?: Stage; // v0.2：code 阶段逐 token 会带 stage；PM/架构整块产出通常无 token 流
}

export interface ArtifactEventData {
  stage: Stage;
  kind: string; // "prd" | "design" | ...
  data: string; // 阶段产物全文
}

export interface PingEventData {
  t: number; // 心跳，前端忽略内容，仅用于重置超时计时
}

export interface PreviewEventData {
  html: string;
}

export interface DoneEventData {
  app_id: string | null;
  stage: Stage;
  credits_used: number;
}

export interface ErrorEventData {
  code: string;
  message: string;
}

export interface GenerateRequest {
  prompt: string;
  stage?: Stage; // v0 固定 "demo"
  app_id?: string | null;
}

export interface GenerateCallbacks {
  onStage?: (data: StageEventData) => void;
  onToken?: (data: TokenEventData) => void;
  onArtifact?: (data: ArtifactEventData) => void;
  onPreview?: (data: PreviewEventData) => void;
  onPing?: (data: PingEventData) => void;
  onDone?: (data: DoneEventData) => void;
  onError?: (data: ErrorEventData) => void;
}

export interface EstimateResponse {
  workflow: string;
  credits: number;
  breakdown: { item: string; credits: number }[];
}

export interface HealthResponse {
  status: string;
  engine: string;
  stage_support: string[];
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}

// ---------- SSE 流式生成（§1） ----------
//
// 注意：/api/generate 用 POST 发起，EventSource 不支持 POST body，
// 因此这里手动用 fetch + ReadableStream reader 解析 SSE 帧。
// 帧格式：以 "\n\n" 分隔；每帧内按行解析 "event:" 与 "data:"。

export async function generateStream(
  prompt: string,
  callbacks: GenerateCallbacks,
  opts?: { stage?: Stage; app_id?: string | null; signal?: AbortSignal }
): Promise<void> {
  const body: GenerateRequest = {
    prompt,
    stage: opts?.stage ?? "demo",
    app_id: opts?.app_id ?? null,
  };

  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify(body),
      signal: opts?.signal,
    });
  } catch (err) {
    callbacks.onError?.({
      code: "network_error",
      message: err instanceof Error ? err.message : "无法连接后端",
    });
    return;
  }

  if (!response.ok || !response.body) {
    let message = `请求失败：HTTP ${response.status}`;
    try {
      const errBody = (await response.json()) as ApiErrorBody;
      message = errBody.error?.message || message;
    } catch {
      // 忽略非 JSON 错误体
    }
    callbacks.onError?.({ code: "http_error", message });
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      // 按空行分帧。注意：sse-starlette 默认用 CRLF，事件分隔是 "\r\n\r\n"，
      // 之前只按 "\n\n" 分帧会永远匹配不到 → 前端收不到任何 token。
      // 这里用正则兼容 \r\n\r\n / \n\n / \r\r。
      const SEP = /\r\n\r\n|\n\n|\r\r/;
      let m: RegExpMatchArray | null;
      while ((m = SEP.exec(buffer)) !== null) {
        const rawFrame = buffer.slice(0, m.index);
        buffer = buffer.slice((m.index as number) + m[0].length);
        dispatchFrame(rawFrame, callbacks);
      }
    }
    // 处理末尾残留（部分后端可能不以 \n\n 结尾）
    if (buffer.trim().length > 0) {
      dispatchFrame(buffer, callbacks);
    }
  } catch (err) {
    callbacks.onError?.({
      code: "stream_error",
      message: err instanceof Error ? err.message : "读取流失败",
    });
  }
}

function dispatchFrame(rawFrame: string, callbacks: GenerateCallbacks) {
  const lines = rawFrame.split("\n").map((l) => l.replace(/\r$/, ""));
  let eventType = "message";
  const dataLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith("event:")) {
      eventType = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trim());
    }
  }

  if (dataLines.length === 0) return;
  const dataStr = dataLines.join("\n");

  let data: unknown;
  try {
    data = JSON.parse(dataStr);
  } catch {
    return; // 非法 JSON，忽略该帧
  }

  switch (eventType) {
    case "stage":
      callbacks.onStage?.(data as StageEventData);
      break;
    case "token":
      callbacks.onToken?.(data as TokenEventData);
      break;
    case "artifact":
      callbacks.onArtifact?.(data as ArtifactEventData);
      break;
    case "preview":
      callbacks.onPreview?.(data as PreviewEventData);
      break;
    case "ping":
      callbacks.onPing?.(data as PingEventData);
      break;
    case "done":
      callbacks.onDone?.(data as DoneEventData);
      break;
    case "error":
      callbacks.onError?.(data as ErrorEventData);
      break;
    default:
      // 未知事件类型，忽略
      break;
  }
}

// ---------- 报价（§2） ----------

export async function estimate(
  prompt: string,
  workflow: "demo" | "build_mvp" | "deploy" | "fix_bug" = "demo"
): Promise<EstimateResponse> {
  const res = await fetch(`${API_BASE}/api/estimate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ prompt, workflow }),
  });
  if (!res.ok) {
    throw new Error(`估算失败：HTTP ${res.status}`);
  }
  return (await res.json()) as EstimateResponse;
}

// ---------- 健康检查（§7） ----------

export async function health(): Promise<HealthResponse> {
  const res = await fetch(`${API_BASE}/api/health`, {
    headers: { ...authHeaders() },
  });
  if (!res.ok) {
    throw new Error(`健康检查失败：HTTP ${res.status}`);
  }
  return (await res.json()) as HealthResponse;
}

// ---------- 作品 CRUD（v0.1 ⭐，§「登录 + 作品库」） ----------

export interface AppRecord {
  id: string;
  owner?: string | null;
  title: string;
  prompt: string;
  html?: string; // 列表接口可省略该字段
  cover_url?: string | null;
  is_published?: boolean;
  created_at: string;
  updated_at?: string;
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as ApiErrorBody;
    return body.error?.message || fallback;
  } catch {
    return fallback;
  }
}

/** GET /api/apps（Bearer）→ 当前用户作品列表，按 created_at 倒序，可能不含 html。 */
export async function listApps(): Promise<AppRecord[]> {
  const res = await fetch(`${API_BASE}/api/apps`, {
    headers: { ...authHeaders() },
  });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, `获取作品列表失败：HTTP ${res.status}`));
  }
  return (await res.json()) as AppRecord[];
}

/** POST /api/apps（Bearer）{title, prompt, html} → 保存一件生成作品。 */
export async function saveApp(data: {
  title: string;
  prompt: string;
  html: string;
}): Promise<AppRecord> {
  const res = await fetch(`${API_BASE}/api/apps`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, `保存作品失败：HTTP ${res.status}`));
  }
  return (await res.json()) as AppRecord;
}

/** GET /api/apps/{id}（Bearer）→ 含 html，供预览。 */
export async function getApp(id: string): Promise<AppRecord> {
  const res = await fetch(`${API_BASE}/api/apps/${id}`, {
    headers: { ...authHeaders() },
  });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, `获取作品失败：HTTP ${res.status}`));
  }
  return (await res.json()) as AppRecord;
}

/** DELETE /api/apps/{id}（Bearer）→ {ok:true}。 */
export async function deleteApp(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/apps/${id}`, {
    method: "DELETE",
    headers: { ...authHeaders() },
  });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, `删除作品失败：HTTP ${res.status}`));
  }
}
