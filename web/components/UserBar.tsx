"use client";

import { useRouter } from "next/navigation";
import { logout, type AuthUser } from "@/lib/auth";

export function UserBar({ user }: { user: AuthUser | null }) {
  const router = useRouter();

  function handleLogout() {
    logout();
    router.push("/login");
  }

  return (
    <div className="flex items-center gap-2.5 text-sm text-fg">
      {user && (
        <span className="flex items-center gap-2 rounded-full border border-border-subtle bg-panel/60 px-3 py-1 text-xs font-medium text-fg-muted backdrop-blur">
          <span className="h-1.5 w-1.5 rounded-full bg-success" />
          {user.username}
        </span>
      )}
      <button
        type="button"
        onClick={handleLogout}
        className="rounded-full border border-border-subtle bg-panel/60 px-3 py-1 text-xs font-medium text-fg-muted transition hover:border-border-strong hover:text-fg"
      >
        退出登录
      </button>
    </div>
  );
}
