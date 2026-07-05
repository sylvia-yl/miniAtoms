"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { login } from "@/lib/auth";

export default function LoginPage() {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (loading) return;
    setError(null);
    setLoading(true);
    try {
      await login(username, password);
      router.push("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "用户名或密码错误");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="relative flex min-h-screen flex-1 items-center justify-center px-4">
      {/* 背景氛围：点阵 + accent 辉光 */}
      <div className="app-bg" aria-hidden />
      <div className="app-glow" aria-hidden />

      <form
        onSubmit={handleSubmit}
        className="glow-card fade-up relative z-10 w-full max-w-sm rounded-xl border border-border-subtle bg-panel p-8"
      >
        <div className="mb-6 flex items-center gap-3">
          <span className="accent-gradient glow-accent flex h-10 w-10 items-center justify-center rounded-lg text-sm font-bold text-white">
            mA
          </span>
          <div>
            <h1 className="text-lg font-semibold leading-none tracking-tight text-fg">
              miniAtoms
            </h1>
            <p className="mt-1.5 text-xs text-fg-muted">欢迎回来</p>
          </div>
        </div>
        <p className="mb-6 inline-flex items-center gap-2 rounded-full border border-border-subtle bg-bg/50 px-3 py-1 font-mono text-[11px] text-fg-muted">
          演示账号 user / 123
        </p>

        <label
          htmlFor="username"
          className="mb-1.5 block text-sm font-medium text-fg"
        >
          用户名
        </label>
        <input
          id="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder="user"
          autoFocus
          className="mb-4 w-full rounded-xl border border-border-subtle bg-bg/50 px-3.5 py-2.5 text-sm text-fg outline-none transition placeholder:text-fg-faint focus:border-accent-from/60 focus:ring-2 focus:ring-accent-from/25"
        />

        <label
          htmlFor="password"
          className="mb-1.5 block text-sm font-medium text-fg"
        >
          密码
        </label>
        <input
          id="password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="123"
          className="mb-4 w-full rounded-xl border border-border-subtle bg-bg/50 px-3.5 py-2.5 text-sm text-fg outline-none transition placeholder:text-fg-faint focus:border-accent-from/60 focus:ring-2 focus:ring-accent-from/25"
        />

        {error && (
          <p className="mb-4 rounded-xl border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-sm font-medium text-danger">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={loading || !username.trim() || !password.trim()}
          className="accent-gradient glow-accent w-full rounded-xl px-4 py-3 text-sm font-medium text-white transition hover:brightness-110 active:translate-y-px disabled:cursor-not-allowed disabled:opacity-40"
        >
          {loading ? "登录中…" : "登录"}
        </button>
      </form>
    </div>
  );
}
