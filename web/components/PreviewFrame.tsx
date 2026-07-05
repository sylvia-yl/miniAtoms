"use client";

import { useEffect, useRef, useState } from "react";

/**
 * 可玩预览 iframe（从 app/page.tsx 抽出，供 / 与 /app/[id] 复用）。
 *
 * 契约（docs/API_CONTRACT.md §5）：
 * sandbox 仅 "allow-scripts allow-forms allow-popups"，不给 allow-same-origin，
 * 防止生成代码访问父页面/同源资源。
 */
export function PreviewFrame({ html }: { html: string | null }) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [active, setActive] = useState(false);

  function focusIframe() {
    iframeRef.current?.contentWindow?.focus();
  }

  function handleStart() {
    setActive(true);
    focusIframe();
  }

  useEffect(() => {
    if (!active) return;
    function handleKeyDown(e: KeyboardEvent) {
      const focusInIframe = document.activeElement === iframeRef.current;
      const guardedKeys = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " "];
      if (!focusInIframe && guardedKeys.includes(e.key)) {
        e.preventDefault();
        focusIframe();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [active]);

  if (!html) {
    return (
      <div className="flex h-full min-h-[500px] flex-col items-center justify-center gap-4 bg-bg px-6 text-center">
        <span
          className="flex h-12 w-12 items-center justify-center rounded-xl border border-border-subtle text-fg-faint"
          aria-hidden
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2" y="4" width="20" height="14" rx="2" />
            <path d="M8 21h8M12 18v3" />
          </svg>
        </span>
        <p className="text-base font-medium text-fg">还没有预览</p>
        <p className="max-w-xs text-sm leading-relaxed text-fg-muted">
          写下点子并点击生成，可运行的应用就会出现在这里。
        </p>
      </div>
    );
  }

  return (
    <div className="relative h-full min-h-[500px] w-full">
      <iframe
        ref={iframeRef}
        title="preview"
        srcDoc={html}
        sandbox="allow-scripts allow-forms allow-popups"
        tabIndex={0}
        onLoad={() => {
          if (active) focusIframe();
        }}
        onMouseEnter={() => {
          if (active) focusIframe();
        }}
        className="h-full min-h-[500px] w-full border-0 bg-white"
      />
      {!active && (
        <button
          type="button"
          onClick={handleStart}
          className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-bg/70 text-fg backdrop-blur-sm"
        >
          <span className="accent-gradient glow-accent flex items-center gap-2 rounded-xl px-6 py-3 text-sm font-medium text-white transition hover:brightness-110">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
              <path d="M8 5v14l11-7z" />
            </svg>
            点击开始
          </span>
          <span className="max-w-xs rounded-full border border-border-subtle bg-panel/70 px-3 py-1 text-xs text-fg-muted backdrop-blur">
            点击后键盘焦点将进入预览，可正常使用方向键 / 空格等操作
          </span>
        </button>
      )}
    </div>
  );
}
