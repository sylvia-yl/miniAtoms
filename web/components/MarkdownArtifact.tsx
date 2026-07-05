"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * 产品(prd)/架构(design) 产物的 Markdown 渲染（契约「改进：产品/架构产物展示」）。
 * 标题/列表/代码块/表格用 Tailwind 手工排版（未装 @tailwindcss/typography）。
 * Refined Dark：暗底、细边、等宽代码块、克制 accent 点缀。
 */
export function MarkdownArtifact({ content }: { content: string }) {
  return (
    <div className="max-w-none px-4 py-3.5 text-sm leading-relaxed text-fg-muted">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ ...props }) => (
            <h1
              className="mb-3 mt-4 text-lg font-semibold tracking-tight text-fg first:mt-0"
              {...props}
            />
          ),
          h2: ({ ...props }) => (
            <h2
              className="mb-2 mt-5 flex items-center gap-2 text-base font-semibold tracking-tight text-fg first:mt-0 before:h-3.5 before:w-1 before:rounded-full before:accent-gradient before:content-['']"
              {...props}
            />
          ),
          h3: ({ ...props }) => (
            <h3
              className="mb-1.5 mt-4 text-sm font-semibold text-fg"
              {...props}
            />
          ),
          p: ({ ...props }) => <p className="mb-2.5" {...props} />,
          ul: ({ ...props }) => (
            <ul className="mb-3 list-none space-y-1.5 pl-1 [&_li]:relative [&_li]:pl-5 [&_li]:before:absolute [&_li]:before:left-0 [&_li]:before:text-accent-from [&_li]:before:content-['▸']" {...props} />
          ),
          ol: ({ ...props }) => (
            <ol className="mb-3 list-decimal space-y-1.5 pl-5 marker:font-medium marker:text-accent-from" {...props} />
          ),
          li: ({ ...props }) => <li {...props} />,
          strong: ({ ...props }) => (
            <strong className="font-semibold text-fg" {...props} />
          ),
          a: ({ ...props }) => (
            <a
              className="font-medium text-accent-to underline decoration-accent-to/40 underline-offset-2 transition hover:decoration-accent-to"
              target="_blank"
              rel="noreferrer"
              {...props}
            />
          ),
          blockquote: ({ ...props }) => (
            <blockquote
              className="mb-3 rounded-xl border border-border-subtle border-l-2 border-l-accent-from bg-bg/40 px-4 py-2.5 text-fg-muted"
              {...props}
            />
          ),
          hr: () => <hr className="my-4 border-t border-border-subtle" />,
          table: ({ ...props }) => (
            <div className="mb-3 overflow-x-auto rounded-xl border border-border-subtle">
              <table className="w-full border-collapse text-xs" {...props} />
            </div>
          ),
          th: ({ ...props }) => (
            <th
              className="border-b border-border-subtle bg-panel-2 px-3 py-2 text-left font-semibold text-fg"
              {...props}
            />
          ),
          td: ({ ...props }) => (
            <td className="border-b border-border-subtle px-3 py-2" {...props} />
          ),
          code: ({ className, children, ...props }) => {
            const isBlock = /language-/.test(className || "");
            if (isBlock) {
              return (
                <code className={className} {...props}>
                  {children}
                </code>
              );
            }
            return (
              <code
                className="rounded-md border border-border-subtle bg-bg px-1.5 py-0.5 font-mono text-xs text-fg"
                {...props}
              >
                {children}
              </code>
            );
          },
          pre: ({ ...props }) => (
            <pre
              className="mb-3 overflow-auto rounded-xl border border-border-subtle bg-bg p-3.5 font-mono text-xs leading-relaxed text-fg-muted"
              {...props}
            />
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
