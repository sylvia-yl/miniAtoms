/**
 * miniAtoms 前端认证（v0.1 极简）
 * 严格对照 docs/API_CONTRACT.md「⭐ v0.1 登录 + 作品库」。
 *
 * 写死账号 user/123，后端签发 JWT；token 存 localStorage
 * （主应用不在 iframe 内，可用 localStorage）。
 */

const API_BASE =
  process.env.NEXT_PUBLIC_API_BASE || "http://127.0.0.1:8000";

const TOKEN_KEY = "miniatoms_token";
const USER_KEY = "miniatoms_user";

export interface AuthUser {
  id: string;
  username: string;
}

export interface LoginResponse {
  token: string;
  user: AuthUser;
}

interface ApiErrorBody {
  error: { code: string; message: string };
}

/**
 * POST /api/auth/login {username, password}
 * 成功：存 token/user 到 localStorage 并返回。
 * 失败：抛出 Error（message 优先取后端 error.message，否则给出默认提示）。
 */
export async function login(
  username: string,
  password: string
): Promise<LoginResponse> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : "无法连接后端");
  }

  if (!res.ok) {
    let message = "用户名或密码错误";
    try {
      const errBody = (await res.json()) as ApiErrorBody;
      message = errBody.error?.message || message;
    } catch {
      // 忽略非 JSON 错误体
    }
    throw new Error(message);
  }

  const data = (await res.json()) as LoginResponse;
  if (typeof window !== "undefined") {
    localStorage.setItem(TOKEN_KEY, data.token);
    localStorage.setItem(USER_KEY, JSON.stringify(data.user));
  }
  return data;
}

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(TOKEN_KEY);
}

export function getUser(): AuthUser | null {
  if (typeof window === "undefined") return null;
  const raw = localStorage.getItem(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AuthUser;
  } catch {
    return null;
  }
}

export function logout(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

/** 有 token 才带 Authorization header；无 token 时返回空对象（方便 spread）。 */
export function authHeaders(): Record<string, string> {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}
