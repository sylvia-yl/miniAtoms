"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { getToken, getUser, type AuthUser } from "./auth";

/**
 * 客户端路由守卫：无 token 时跳转 /login。
 * `ready` 为 true 才代表鉴权检查完成且已登录，此时页面才应渲染受保护内容。
 */
export function useRequireAuth(): { ready: boolean; user: AuthUser | null } {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);

  useEffect(() => {
    const token = getToken();
    if (!token) {
      router.replace("/login");
      return;
    }
    // 延迟到微任务里再 setState，避免在 effect 体内直接同步 setState
    // （react-hooks/set-state-in-effect）；getUser() 本身是同步读 localStorage。
    Promise.resolve().then(() => {
      setUser(getUser());
      setReady(true);
    });
  }, [router]);

  return { ready, user };
}
