"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  generateStream,
  health,
  listApps,
  saveApp,
  type AppRecord,
  type ArtifactEventData,
  type DoneEventData,
  type ErrorEventData,
  type StageEventData,
  type TokenEventData,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { UserBar } from "@/components/UserBar";
import { PreviewFrame } from "@/components/PreviewFrame";
import { MarkdownArtifact } from "@/components/MarkdownArtifact";

type BackendStatus = "checking" | "online" | "offline";
type StageStatusValue = "pending" | "running" | "done" | "error";

interface StageState {
  status: StageStatusValue;
  startedAt?: number;
  endedAt?: number;
}

type NoticeType = "error" | "aborted" | "silent";
interface StatusNotice {
  type: NoticeType;
  message: string;
}

// v0.2 多智能体默认阶段顺序；仅作为 /api/health 尚未返回或后端离线时的兜底展示，
// 一旦拿到 stage_support 或遇到未知 stage 的 stage:start 事件，会动态覆盖/追加。
const DEFAULT_STAGE_ORDER = ["product", "architect", "code"];

const STAGE_LABELS: Record<string, string> = {
  demo: "Demo",
  product: "产品分析",
  architect: "架构",
  code: "代码",
  test: "测试",
  deploy: "部署",
};

const STAGE_RUNNING_HINT: Record<string, string> = {
  product: "产品经理正在分析需求…",
  architect: "架构师正在设计系统…",
  code: "工程师正在编写代码…",
  test: "正在编写测试…",
  deploy: "正在部署…",
};

// 测试/部署为付费阶段：仅在 Stepper 末尾以 🔒 展示，不参与真实生成流程
//（§2.5 分层漏斗收费闸门的"展示"，按需求不实现真功能）。
const LOCKED_STAGES = ["test", "deploy"];

const SOFT_TIMEOUT_MS = 90_000; // 单阶段软超时：90s 无 token/ping/artifact/stage
const HARD_TIMEOUT_MS = 5 * 60_000; // 全局硬超时：5 分钟

function makeInitialStageStates(order: string[]): Record<string, StageState> {
  const map: Record<string, StageState> = {};
  for (const s of order) map[s] = { status: "pending" };
  return map;
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  if (m > 0) return `${m}分${s}秒`;
  return `${s}秒`;
}

export default function Home() {
  const { ready, user } = useRequireAuth();

  const [prompt, setPrompt] = useState("");
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [statusNotice, setStatusNotice] = useState<StatusNotice | null>(null);
  const [backendStatus, setBackendStatus] = useState<BackendStatus>("checking");

  const [stageOrder, setStageOrder] = useState<string[]>(DEFAULT_STAGE_ORDER);
  const [stageStates, setStageStates] = useState<Record<string, StageState>>(
    makeInitialStageStates(DEFAULT_STAGE_ORDER)
  );
  const [artifacts, setArtifacts] = useState<Record<string, ArtifactEventData>>(
    {}
  );
  const [tokensByStage, setTokensByStage] = useState<Map<string, string>>(
    new Map()
  );
  const [slowWarning, setSlowWarning] = useState(false);
  const [hardTimeoutHit, setHardTimeoutHit] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const [myApps, setMyApps] = useState<AppRecord[]>([]);
  const [myAppsLoading, setMyAppsLoading] = useState(false);
  const [myAppsError, setMyAppsError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const currentStageRef = useRef<string | null>(null);
  const tokensByStageRef = useRef<Map<string, string>>(new Map());
  const softTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function refreshApps() {
    setMyAppsLoading(true);
    setMyAppsError(null);
    try {
      const data = await listApps();
      setMyApps(data);
    } catch (err) {
      setMyAppsError(err instanceof Error ? err.message : "加载作品列表失败");
    } finally {
      setMyAppsLoading(false);
    }
  }

  // 首次加载走 .then/.catch（而非直接调用带同步 setState 的 refreshApps），
  // 避免在 effect 体内直接触发 setState（react-hooks/set-state-in-effect）。
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    listApps()
      .then((data) => {
        if (!cancelled) setMyApps(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setMyAppsError(err instanceof Error ? err.message : "加载作品列表失败");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [ready]);

  useEffect(() => {
    let cancelled = false;
    health()
      .then((data) => {
        if (cancelled) return;
        setBackendStatus("online");
        const supported = (data.stage_support || []).filter(
          (s) => s !== "demo"
        );
        if (supported.length > 0) {
          setStageOrder(supported);
          setStageStates(makeInitialStageStates(supported));
        }
      })
      .catch(() => {
        if (!cancelled) setBackendStatus("offline");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 生成过程中每秒刷新一次，驱动“进行中”阶段的耗时实时增长
  useEffect(() => {
    if (!isGenerating) return;
    const id = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isGenerating]);

  function clearTimers() {
    if (softTimerRef.current) {
      clearTimeout(softTimerRef.current);
      softTimerRef.current = null;
    }
    if (hardTimerRef.current) {
      clearTimeout(hardTimerRef.current);
      hardTimerRef.current = null;
    }
  }

  // 任意 token / stage / ping / artifact 都要重置该计时器
  function resetSoftTimer() {
    if (softTimerRef.current) clearTimeout(softTimerRef.current);
    setSlowWarning(false);
    softTimerRef.current = setTimeout(() => {
      setSlowWarning(true);
    }, SOFT_TIMEOUT_MS);
  }

  function startHardTimer() {
    if (hardTimerRef.current) clearTimeout(hardTimerRef.current);
    hardTimerRef.current = setTimeout(() => {
      setHardTimeoutHit(true);
    }, HARD_TIMEOUT_MS);
  }

  function ensureStageInOrder(stage: string) {
    setStageOrder((prev) => (prev.includes(stage) ? prev : [...prev, stage]));
    setStageStates((prev) =>
      prev[stage] ? prev : { ...prev, [stage]: { status: "pending" } }
    );
  }

  function handleCancel() {
    abortRef.current?.abort();
  }

  async function handleGenerate() {
    if (!prompt.trim() || isGenerating) return;

    setIsGenerating(true);
    setStatusNotice(null);
    setPreviewHtml(null);
    setSlowWarning(false);
    setHardTimeoutHit(false);
    setArtifacts({});
    setTokensByStage(new Map());
    tokensByStageRef.current = new Map();
    currentStageRef.current = null;
    setStageStates(makeInitialStageStates(stageOrder));

    const controller = new AbortController();
    abortRef.current = controller;

    let gotPreview = false;
    let finalHtml: string | null = null;
    // 四态：done（正常完成）/ error（后端或网络错误）/ aborted（用户取消）/ silent（静默断流，什么都没收到就结束了）
    let finishState: "done" | "error" | "aborted" | "silent" = "silent";

    startHardTimer();
    resetSoftTimer();

    try {
      await generateStream(
        prompt,
        {
          onStage: (data: StageEventData) => {
            resetSoftTimer();
            ensureStageInOrder(data.stage);
            if (data.status === "start") {
              currentStageRef.current = data.stage;
              setStageStates((prev) => ({
                ...prev,
                [data.stage]: { status: "running", startedAt: Date.now() },
              }));
            } else if (data.status === "done") {
              setStageStates((prev) => ({
                ...prev,
                [data.stage]: {
                  ...(prev[data.stage] ?? { status: "running" }),
                  status: "done",
                  endedAt: Date.now(),
                },
              }));
            }
          },
          onArtifact: (data: ArtifactEventData) => {
            resetSoftTimer();
            setArtifacts((prev) => ({ ...prev, [data.stage]: data }));
          },
          onToken: (data: TokenEventData) => {
            resetSoftTimer();
            const stageKey = data.stage ?? currentStageRef.current ?? "unknown";
            const next = new Map(tokensByStageRef.current);
            next.set(stageKey, (next.get(stageKey) ?? "") + data.text);
            tokensByStageRef.current = next;
            setTokensByStage(next);
          },
          onPreview: (data) => {
            resetSoftTimer();
            gotPreview = true;
            finalHtml = data.html;
            setPreviewHtml(data.html);
          },
          onPing: () => {
            resetSoftTimer();
          },
          onDone: (data: DoneEventData) => {
            if (!gotPreview) {
              const fallback =
                tokensByStageRef.current.get("code") ??
                tokensByStageRef.current.get(data.stage) ??
                "";
              if (fallback) {
                finalHtml = fallback;
                setPreviewHtml(fallback);
              }
            }
            setStageStates((prev) => {
              const key = data.stage;
              if (!prev[key] || prev[key].status === "done") return prev;
              return {
                ...prev,
                [key]: { ...prev[key], status: "done", endedAt: Date.now() },
              };
            });
            finishState = "done";

            // 契约「⭐ v0.1」：生成 done 后自动存库，使“生成即进作品库”。
            const htmlToSave = finalHtml;
            if (htmlToSave) {
              const title = prompt.trim().slice(0, 20) || "未命名作品";
              saveApp({ title, prompt, html: htmlToSave })
                .then(() => refreshApps())
                .catch((err) => {
                  setStatusNotice({
                    type: "silent",
                    message:
                      "作品已生成，但自动保存到作品库失败：" +
                      (err instanceof Error ? err.message : "未知错误"),
                  });
                });
            }
          },
          onError: (data: ErrorEventData) => {
            if (controller.signal.aborted) {
              // 用户主动取消触发的读流失败，不算真错误
              finishState = "aborted";
              return;
            }
            setStatusNotice({
              type: "error",
              message: `${data.code}: ${data.message}`,
            });
            const stageKey = currentStageRef.current;
            if (stageKey) {
              setStageStates((prev) => ({
                ...prev,
                [stageKey]: {
                  ...prev[stageKey],
                  status: "error",
                  endedAt: Date.now(),
                },
              }));
            }
            finishState = "error";
          },
        },
        { stage: "code", signal: controller.signal }
      );
    } catch (err) {
      if (controller.signal.aborted) {
        finishState = "aborted";
      } else {
        finishState = "error";
        setStatusNotice({
          type: "error",
          message: err instanceof Error ? err.message : "生成失败，请重试",
        });
      }
    } finally {
      clearTimers();
      setIsGenerating(false);
      setHardTimeoutHit(false);
      setSlowWarning(false);
      if (finishState === "aborted") {
        setStatusNotice((prev) => prev ?? { type: "aborted", message: "已取消生成" });
      } else if (finishState === "silent") {
        setStatusNotice((prev) => prev ?? { type: "silent", message: "连接意外中断（未收到完成或错误信号），请重试" });
      }
      abortRef.current = null;
    }
  }

  // 代码阶段的实时 token 流（assemble_html 直出的 HTML 源码）
  const codeOutput = tokensByStage.get("code") ?? "";

  if (!ready) return null;

  return (
    <div className="relative flex min-h-screen flex-col">
      {/* 背景氛围：点阵 + accent 辉光（固定最底层） */}
      <div className="app-bg" aria-hidden />
      <div className="app-glow" aria-hidden />

      <header className="sticky top-0 z-20 flex items-center justify-between border-b border-border-subtle bg-bg/70 px-6 py-3.5 backdrop-blur-xl">
        <div className="flex items-center gap-3">
          <span className="accent-gradient glow-accent flex h-9 w-9 items-center justify-center rounded-lg text-sm font-bold text-white">
            mA
          </span>
          <div>
            <h1 className="text-[15px] font-semibold leading-none tracking-tight text-fg">
              miniAtoms
            </h1>
            <p className="mt-1 text-[11px] font-medium text-fg-faint">
              多智能体生成 · 产品分析 → 架构 → 代码
            </p>
          </div>
        </div>
        <div className="flex items-center gap-4">
          <BackendIndicator status={backendStatus} />
          <UserBar user={user} />
        </div>
      </header>

      {/* ===== Hero ===== */}
      <section className="relative z-10 px-4 pt-14 pb-4 text-center fade-up">
        <span className="mb-5 inline-flex items-center gap-2 rounded-full border border-border-subtle bg-panel/60 px-3.5 py-1 text-xs font-medium text-fg-muted backdrop-blur">
          <span className="h-1.5 w-1.5 rounded-full accent-gradient" />
          多智能体 · 实时流式生成
        </span>
        <h2 className="mx-auto max-w-3xl text-4xl font-semibold leading-[1.15] tracking-tight text-fg md:text-5xl">
          用一句话，生成
          <span className="accent-text"> 可运行 </span>
          的 Web 应用
        </h2>
        <p className="mx-auto mt-5 max-w-xl text-base leading-relaxed text-fg-muted">
          写下你的点子，产品经理、架构师、工程师三位智能体接力开工，
          实时产出一个能直接运行的成品。
        </p>
      </section>

      <main className="relative z-10 grid flex-1 grid-cols-1 gap-4 p-4 md:grid-cols-2">
        {/* 左栏：输入 + 阶段工作台 */}
        <section className="flex flex-col gap-4">
          <div className="glow-card flex flex-col gap-3 rounded-xl border border-border-subtle bg-panel p-5">
            <label
              htmlFor="prompt"
              className="text-sm font-medium text-fg"
            >
              你的点子
            </label>
            <textarea
              id="prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="做一个待办事项 App，带添加 / 删除 / 勾选完成"
              rows={5}
              disabled={isGenerating}
              className="w-full resize-none rounded-xl border border-border-subtle bg-bg/50 px-3.5 py-3 text-sm leading-relaxed text-fg outline-none transition placeholder:text-fg-faint focus:border-accent-from/60 focus:ring-2 focus:ring-accent-from/25 disabled:cursor-not-allowed disabled:opacity-60"
            />
            <div className="flex items-center gap-3">
              <button
                onClick={isGenerating ? handleCancel : handleGenerate}
                disabled={
                  !isGenerating && (!prompt.trim() || backendStatus === "offline")
                }
                className={
                  isGenerating
                    ? "self-start rounded-xl border border-border-strong bg-panel-2 px-6 py-2.5 text-sm font-medium text-fg transition hover:border-fg-faint"
                    : "accent-gradient glow-accent self-start rounded-xl px-6 py-2.5 text-sm font-medium text-white transition hover:brightness-110 active:translate-y-px disabled:cursor-not-allowed disabled:opacity-40"
                }
              >
                {isGenerating ? "取消生成" : "开始生成"}
              </button>
            </div>
            <p className="rounded-xl border border-border-subtle bg-bg/40 px-3.5 py-2.5 text-xs leading-relaxed text-fg-muted">
              多智能体生成（产品分析 → 架构 → 代码）通常需要 30 秒到数分钟，比单次
              demo 慢，请耐心等待，生成过程中可随时取消。
            </p>
            {backendStatus === "offline" && (
              <p className="rounded-xl border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-sm font-medium text-danger">
                后端未启动，请先运行后端服务（
                {process.env.NEXT_PUBLIC_API_BASE || "http://127.0.0.1:8000"}
                ）
              </p>
            )}
            {statusNotice && (
              <p
                className={
                  statusNotice.type === "error"
                    ? "rounded-xl border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-sm font-medium text-danger"
                    : statusNotice.type === "silent"
                      ? "rounded-xl border border-lock/40 bg-lock/10 px-3.5 py-2.5 text-sm font-medium text-lock"
                      : "rounded-xl border border-border-subtle bg-bg/40 px-3.5 py-2.5 text-sm text-fg-muted"
                }
              >
                {statusNotice.type === "error" ? "出错了：" : ""}
                {statusNotice.message}
              </p>
            )}
          </div>

          <Stepper order={stageOrder} states={stageStates} nowTick={nowTick} />

          {isGenerating && slowWarning && (
            <div className="rounded-xl border border-lock/40 bg-lock/10 px-4 py-2.5 text-sm font-medium text-lock">
              该阶段较慢，仍在进行中，请继续等待…
            </div>
          )}
          {isGenerating && hardTimeoutHit && (
            <div className="flex items-center justify-between rounded-xl border border-danger/40 bg-danger/10 px-4 py-2.5 text-sm font-medium text-danger">
              <span>生成已超过 5 分钟，可能卡住了，建议取消后重试。</span>
              <button
                onClick={handleCancel}
                className="ml-3 shrink-0 rounded-full border border-danger/50 px-3 py-1 text-xs font-medium text-danger transition hover:bg-danger/15"
              >
                取消
              </button>
            </div>
          )}

          {/* 三个阶段输出框：产品 PRD / 架构设计 / 代码（各自独立、清晰可见） */}
          <OutputCard title="产品 PRD" status={stageStates["product"]?.status}>
            {artifacts["product"] ? (
              <MarkdownArtifact content={artifacts["product"].data} />
            ) : (
              <OutputPlaceholder
                running={stageStates["product"]?.status === "running"}
                hint={STAGE_RUNNING_HINT["product"]}
              />
            )}
          </OutputCard>

          <OutputCard title="架构设计" status={stageStates["architect"]?.status}>
            {artifacts["architect"] ? (
              <MarkdownArtifact content={artifacts["architect"].data} />
            ) : (
              <OutputPlaceholder
                running={stageStates["architect"]?.status === "running"}
                hint={STAGE_RUNNING_HINT["architect"]}
              />
            )}
          </OutputCard>

          <OutputCard title="代码" status={stageStates["code"]?.status}>
            {codeOutput ? (
              <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all bg-bg p-4 font-mono text-xs leading-relaxed text-fg-muted">
                {codeOutput}
              </pre>
            ) : (
              <OutputPlaceholder
                running={stageStates["code"]?.status === "running"}
                hint={STAGE_RUNNING_HINT["code"]}
              />
            )}
          </OutputCard>
        </section>

        {/* 右栏：预览 */}
        <section className="glow-card flex flex-col rounded-xl border border-border-subtle bg-panel p-5">
          <h2 className="mb-3 flex items-center gap-2 text-sm font-medium text-fg">
            预览
            <span className="rounded-full border border-border-subtle bg-bg/60 px-2 py-0.5 font-mono text-[11px] text-fg-muted">
              Interactive Demo · mock
            </span>
          </h2>
          <div className="flex-1 overflow-hidden rounded-xl border border-border-subtle bg-bg">
            {/* key=previewHtml：每次拿到新的 HTML 产物都重新挂载，遮罩态自然重置，避免在 effect 里同步 setState */}
            <PreviewFrame key={previewHtml ?? "empty"} html={previewHtml} />
          </div>
        </section>
      </main>

      <MyAppsPanel
        apps={myApps}
        loading={myAppsLoading}
        error={myAppsError}
        onRefresh={refreshApps}
      />
    </div>
  );
}

function BackendIndicator({ status }: { status: BackendStatus }) {
  const dot =
    status === "online"
      ? "bg-success"
      : status === "offline"
        ? "bg-danger"
        : "bg-lock";
  const text =
    status === "online" ? "后端在线" : status === "offline" ? "后端离线" : "检测中…";

  return (
    <div className="hidden items-center gap-2 rounded-full border border-border-subtle bg-panel/60 px-3 py-1 text-xs font-medium text-fg-muted backdrop-blur sm:flex">
      <span className={`h-2 w-2 rounded-full ${dot}`} />
      {text}
    </div>
  );
}

// ---------- 阶段 Stepper ----------

function Stepper({
  order,
  states,
  nowTick,
}: {
  order: string[];
  states: Record<string, StageState>;
  nowTick: number;
}) {
  return (
    <div className="glow-card flex items-center gap-1 overflow-x-auto rounded-xl border border-border-subtle bg-panel p-5">
      {order.map((stage) => {
        const state = states[stage] ?? { status: "pending" };
        const label = STAGE_LABELS[stage] ?? stage;
        const elapsed =
          state.startedAt != null
            ? (state.endedAt ?? nowTick) - state.startedAt
            : null;
        const done = state.status === "done";
        return (
          <div key={stage} className="flex items-center gap-1">
            <div className="flex flex-col items-center gap-1.5">
              <StageBadge status={state.status} />
              <span
                className={
                  "whitespace-nowrap text-xs font-medium " +
                  (state.status === "pending" ? "text-fg-faint" : "text-fg")
                }
              >
                {label}
              </span>
              <span className="h-3 font-mono text-[10px] text-fg-faint">
                {elapsed != null ? formatDuration(elapsed) : ""}
              </span>
            </div>
            {/* 真实阶段后总有连接线（其后紧跟付费锁定阶段） */}
            <div
              className={
                "mb-4 h-px w-8 shrink-0 " +
                (done ? "accent-gradient" : "bg-border-subtle")
              }
            />
          </div>
        );
      })}
      {/* 付费锁定阶段：测试 / 部署 —— 仅展示，需付费解锁，不参与生成 */}
      {LOCKED_STAGES.map((stage, idx) => (
        <div key={stage} className="flex items-center gap-1">
          <div
            className="flex flex-col items-center gap-1.5"
            title="付费阶段：需解锁后才推进（当前仅展示，不实现）"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-full border border-lock/40 bg-lock/10 text-xs text-lock">
              🔒
            </span>
            <span className="whitespace-nowrap text-xs font-medium text-fg-faint">
              {STAGE_LABELS[stage] ?? stage}
            </span>
            <span className="h-3 whitespace-nowrap text-[10px] font-medium text-lock">
              付费解锁
            </span>
          </div>
          {idx < LOCKED_STAGES.length - 1 && (
            <div className="mb-4 h-px w-8 shrink-0 bg-border-subtle" />
          )}
        </div>
      ))}
    </div>
  );
}

function StageBadge({ status }: { status: StageStatusValue }) {
  if (status === "done") {
    return (
      <span className="accent-gradient flex h-8 w-8 items-center justify-center rounded-full text-xs font-semibold text-white">
        ✓
      </span>
    );
  }
  if (status === "error") {
    return (
      <span className="flex h-8 w-8 items-center justify-center rounded-full border border-danger/50 bg-danger/10 text-xs font-semibold text-danger">
        ✕
      </span>
    );
  }
  if (status === "running") {
    return (
      <span className="flex h-8 w-8 items-center justify-center rounded-full border-2 border-accent-from border-t-transparent animate-spin" />
    );
  }
  return (
    <span className="flex h-8 w-8 items-center justify-center rounded-full border border-border-subtle bg-bg/50" />
  );
}

// ---------- 阶段产物（Markdown 卡片式渲染） ----------

// ---------- 阶段输出卡片：产品 PRD / 架构设计 / 代码 ----------

function OutputCard({
  title,
  status,
  children,
}: {
  title: string;
  status?: StageStatusValue;
  children: ReactNode;
}) {
  return (
    <div className="glow-card overflow-hidden rounded-xl border border-border-subtle bg-panel">
      <div className="flex items-center gap-2 border-b border-border-subtle px-5 py-3">
        <h2 className="text-sm font-medium text-fg">{title}</h2>
        <StageStatusChip status={status} />
      </div>
      <div className="max-h-96 overflow-auto">{children}</div>
    </div>
  );
}

function StageStatusChip({ status }: { status?: StageStatusValue }) {
  if (status === "running") {
    return (
      <span className="ml-auto flex items-center gap-1.5 rounded-full border border-accent-from/40 bg-accent-from/10 px-2 py-0.5 text-[11px] font-medium text-fg-muted">
        <span className="h-3 w-3 animate-spin rounded-full border-2 border-accent-from border-t-transparent" />
        生成中
      </span>
    );
  }
  if (status === "done") {
    return (
      <span className="ml-auto rounded-full border border-success/40 bg-success/10 px-2 py-0.5 text-[11px] font-medium text-success">
        已完成
      </span>
    );
  }
  if (status === "error") {
    return (
      <span className="ml-auto rounded-full border border-danger/40 bg-danger/10 px-2 py-0.5 text-[11px] font-medium text-danger">
        出错
      </span>
    );
  }
  return (
    <span className="ml-auto rounded-full border border-border-subtle bg-bg/60 px-2 py-0.5 text-[11px] text-fg-faint">
      待生成
    </span>
  );
}

function OutputPlaceholder({
  running,
  hint,
}: {
  running?: boolean;
  hint?: string;
}) {
  return (
    <div className="px-5 py-8 text-center text-xs text-fg-faint">
      {running ? hint ?? "生成中…" : "（等待生成…）"}
    </div>
  );
}

// ---------- 我的作品 ----------

function MyAppsPanel({
  apps,
  loading,
  error,
  onRefresh,
}: {
  apps: AppRecord[];
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
}) {
  return (
    <section className="glow-card relative z-10 mx-4 mb-6 flex flex-col gap-3 rounded-xl border border-border-subtle bg-panel p-5">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium text-fg">我的作品</h2>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="rounded-full border border-border-subtle bg-bg/50 px-3 py-1 text-xs font-medium text-fg-muted transition hover:border-border-strong hover:text-fg disabled:cursor-not-allowed disabled:opacity-50"
        >
          {loading ? "刷新中…" : "刷新"}
        </button>
      </div>
      {error && (
        <p className="rounded-xl border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-sm font-medium text-danger">
          {error}
        </p>
      )}
      {!error && !loading && apps.length === 0 && (
        <div className="flex flex-col items-center gap-2.5 rounded-xl border border-dashed border-border-subtle bg-bg/30 px-4 py-12 text-center">
          <span
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-border-subtle text-fg-faint"
            aria-hidden
          >
            {/* 简洁线框图标 */}
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="3" />
              <path d="M3 9h18M9 21V9" />
            </svg>
          </span>
          <p className="text-sm font-medium text-fg">还没有作品</p>
          <p className="max-w-xs text-xs leading-relaxed text-fg-muted">
            生成完成后会自动出现在这里，写下你的第一个点子吧。
          </p>
        </div>
      )}
      {apps.length > 0 && (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {apps.map((app) => (
            <li key={app.id}>
              <Link
                href={`/app/${app.id}`}
                className="group block overflow-hidden rounded-xl border border-border-subtle bg-panel-2 transition hover:border-border-strong"
              >
                <div className="accent-gradient h-1 w-full opacity-70 transition group-hover:opacity-100" />
                <div className="p-4">
                  <p className="truncate text-sm font-medium text-fg">
                    {app.title}
                  </p>
                  <p className="mt-2 flex items-center gap-1.5 font-mono text-[11px] text-fg-faint">
                    {formatAppDate(app.created_at)}
                  </p>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function formatAppDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}
