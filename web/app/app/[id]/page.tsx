"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { deleteApp, getApp, type AppRecord } from "@/lib/api";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { UserBar } from "@/components/UserBar";
import { PreviewFrame } from "@/components/PreviewFrame";

export default function AppDetailPage() {
  const { ready, user } = useRequireAuth();
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const id = params?.id;

  const [app, setApp] = useState<AppRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  // 用 .then/.catch/.finally 而非 async/await 直接在 effect 体内 setState，
  // 避免触发 react-hooks/set-state-in-effect。
  useEffect(() => {
    if (!ready || !id) return;
    let cancelled = false;
    getApp(id)
      .then((data) => {
        if (!cancelled) setApp(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "加载作品失败");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ready, id]);

  async function handleDelete() {
    if (!id) return;
    setDeleting(true);
    try {
      await deleteApp(id);
      router.push("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除失败");
      setDeleting(false);
    }
  }

  if (!ready) return null;

  return (
    <div className="relative flex min-h-screen flex-col">
      {/* 背景氛围：点阵 + accent 辉光 */}
      <div className="app-bg" aria-hidden />
      <div className="app-glow" aria-hidden />

      <header className="sticky top-0 z-20 flex items-center justify-between border-b border-border-subtle bg-bg/70 px-6 py-3.5 backdrop-blur-xl">
        <div className="flex items-center gap-3">
          <Link
            href="/"
            className="rounded-full border border-border-subtle bg-panel/60 px-3 py-1 text-xs font-medium text-fg-muted transition hover:border-border-strong hover:text-fg"
          >
            ← 返回
          </Link>
          <div className="flex items-center gap-2.5">
            <span className="accent-gradient flex h-7 w-7 items-center justify-center rounded-lg text-xs font-bold text-white">
              mA
            </span>
            <h1 className="text-[15px] font-semibold tracking-tight text-fg">
              miniAtoms
            </h1>
          </div>
        </div>
        <UserBar user={user} />
      </header>

      <main className="relative z-10 mx-auto flex w-full max-w-5xl flex-1 flex-col gap-4 p-4">
        {loading && (
          <p className="glow-card rounded-xl border border-border-subtle bg-panel px-4 py-3 text-sm font-medium text-fg-muted">
            加载中…
          </p>
        )}
        {error && (
          <p className="glow-card rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm font-medium text-danger">
            {error}
          </p>
        )}
        {app && (
          <>
            <div className="glow-card flex items-start justify-between gap-4 rounded-xl border border-border-subtle bg-panel p-5 fade-up">
              <div className="min-w-0">
                <h2 className="text-xl font-semibold tracking-tight text-fg">
                  {app.title}
                </h2>
                <p className="mt-2.5 whitespace-pre-wrap text-sm leading-relaxed text-fg-muted">
                  {app.prompt}
                </p>
                <p className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-border-subtle bg-bg/50 px-2.5 py-0.5 font-mono text-[11px] text-fg-faint">
                  {formatDate(app.created_at)}
                </p>
              </div>
              <button
                type="button"
                onClick={handleDelete}
                disabled={deleting}
                className="shrink-0 rounded-xl border border-danger/40 px-4 py-2 text-sm font-medium text-danger transition hover:bg-danger/10 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {deleting ? "删除中…" : "删除"}
              </button>
            </div>
            <div className="glow-card min-h-[500px] flex-1 overflow-hidden rounded-xl border border-border-subtle bg-bg">
              <PreviewFrame html={app.html ?? null} />
            </div>
          </>
        )}
      </main>
    </div>
  );
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}
