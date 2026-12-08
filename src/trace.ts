/** 页面调试日志，以及前后端共享的脱敏诊断事件白名单。 */
import { backgroundBusinessEvents, businessOperations, workspaceBusinessEvents } from "./business-log";

export type TraceLevel = "debug" | "info" | "warn" | "error";

export type TraceEntry = {
  /** 当前页面内单调自增序号。 */
  id: number;
  t: number;
  level: TraceLevel;
  /** 事件来源：api / ai / classify / print / treasury / budget / store / ui … */
  scope: string;
  /** 短码事件名，如 "ai.classify.done"、"POST /api/model-state"。 */
  event: string;
  detail?: string;
  durationMs?: number;
  operationId?: string;
  status?: number;
  exitCode?: number;
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  inputCount?: number;
  processedCount?: number;
  failedCount?: number;
  concurrencyLimit?: number;
  addedCount?: number;
  removedCount?: number;
  failureCategory?: "missing_input" | "unavailable" | "incomplete" | "timeout" | "authentication" | "invalid_input" | "permission_denied" | "conflict" | "unknown";
  discoveryResult?: "resolved" | "timeout" | "invalid_address" | "unavailable";
  /** 结构化补充（序列化截断存储，仅调试用途）。 */
  data?: unknown;
  /** 任务标签（如 "online:贵阳差旅"）：区分并聚合并发任务的事件。 */
  task?: string;
};

const MAX_ENTRIES = 800;
const entries: TraceEntry[] = [];
let nextId = 1;
let version = 0;
const listeners = new Set<() => void>();
let traceSink: ((entry: TraceEntry) => void) | undefined;

export function setTraceSink(sink: ((entry: TraceEntry) => void) | undefined) { traceSink = sink; }

const emit = () => {
  version += 1;
  for (const listener of listeners) listener();
};

export function trace(entry: Omit<TraceEntry, "id" | "t"> & { t?: number }): TraceEntry {
  const full: TraceEntry = { id: nextId++, t: entry.t ?? Date.now(), ...entry };
  entries.push(full);
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
  emit();
  try { traceSink?.(full); } catch { /* 日志不可影响业务 */ }
  return full;
}

export function traceEntriesAfter(afterId: number): TraceEntry[] {
  if (afterId <= 0) return entries.slice();
  // 二分找第一个 id > afterId 的位置（entries 按 id 递增）。
  let lo = 0;
  let hi = entries.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (entries[mid].id <= afterId) lo = mid + 1;
    else hi = mid;
  }
  return entries.slice(lo);
}

export function latestTraceId(): number {
  return entries.length ? entries[entries.length - 1].id : 0;
}

export function subscribeTrace(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getTraceVersion(): number {
  return version;
}

export const diagnosticRoutes = new Set([
  "/api/first-run", "/api/school-runtime", "/api/import", "/api/auto-classify", "/api/evidence-search",
  "/api/model-state", "/api/split-line", "/api/move-line", "/api/treasury-poll", "/api/print", "/api/print-confirm",
  "/api/online-submit", "/api/online-submit-decide", "/api/online-submit-stop",
  "/api/elab-hc-submit", "/api/elab-hc-stop", "/api/elab-hc-sync", "/api/elab-csf-submit", "/api/elab-csf-stop",
  "/api/ai-backend-test-stream", "/api/app-update",
]);
export const diagnosticEvents: Record<string, readonly string[]> = {
  ui: ["render-error", "window-error", "unhandled-rejection"],
  ai: ["classify.done", "backend-test.failed"],
  classify: ["started", "rules-completed", "ai-completed", "saved", "completed", "failed", "missing-input", "no-materials", "incomplete-result", "file-completed", "file-failed"],
  "line-move": ["archive", "restore", "submit", "archive-failed", "restore-failed", "submit-failed"],
  import: ["started", "completed", "duplicate", "failed"],
  matching: ["links-changed"],
  "model-state": ["stale-merge-fail"],
  "receipt-lines": ["stale-snapshot-merged", "elab-bill-misplaced-stripped", "elab-bill-restored"],
  labor: ["auto-generated", "auto-generate-failed", "roster-saved", "roster-save-failed", "generated", "generate-failed", "confirmed", "confirmation-cancelled", "confirm-failed", "enabled", "disabled", "settings-failed"],
  span: ["receipt.classification", "receipt.classification.ai", "receipt.treasury.poll", "receipt.online-submit", "receipt.elab-hc", "receipt.elab-csf"],
  "evidence-search": ["ai-degraded", "linked"],
  treasury: ["poll.start", "poll.done", "poll.failed"],
  "data-library": ["use.scheduled", "migrate.scheduled", "backup.scheduled", "restore.scheduled", "use.completed", "migrate.completed", "backup.completed", "restore.completed", "use.failed", "migrate.failed", "backup.failed", "restore.failed"],
  update: ["check-started", "current", "unavailable", "development", "pending", "check-failed", "applied", "failed"],
  print: ["lp.submit", "lp.fail", "lp.done", "lp.lost", "lp.unconfirmed"],
  "online-submit": ["start", "failed", "stopped", "awaiting", "submitted", "withdrawn", "bill-registered", "bill-unregistered", "bill-registration-failed", "bill-unregistration-failed"],
  "elab-hc": ["start", "failed", "stopped", "draft_saved", "submitted", "status-synced", "bill-registered", "bill-registration-failed", "auto-synced", "auto-sync-failed", "bill-removed", "amount-realigned", "bill-printed", "bill-discovered"],
  "elab-csf": ["start", "failed", "stopped", "draft_saved", "submitted", "bill-registered", "bill-registration-failed", "auto-synced", "auto-sync-failed"],
};

for (const [, , scope, event] of businessOperations) diagnosticEvents[scope] = [...(diagnosticEvents[scope] ?? []), event];
for (const [scope, event] of backgroundBusinessEvents) diagnosticEvents[scope] = [...(diagnosticEvents[scope] ?? []), event];
diagnosticEvents.workspace = workspaceBusinessEvents.map(([event]) => event);

export const diagnosticHeader = "X-Receipt-Operation-Id";
export const diagnosticLimit = 200;

export function isDiagnosticRoute(pathname: string) {
  return diagnosticRoutes.has(pathname);
}

export type DiagnosticEvent = {
  t: number;
  level: TraceLevel;
  scope: string;
  event: string;
  operationId?: string;
  status?: number;
  durationMs?: number;
  exitCode?: number;
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  inputCount?: number;
  processedCount?: number;
  failedCount?: number;
  concurrencyLimit?: number;
  addedCount?: number;
  removedCount?: number;
  failureCategory?: TraceEntry["failureCategory"];
};

export function isRoutineModelRequest(input: { scope: string; event: string; status?: number }) {
  return input.scope === "api" && /^(GET|PUT) \/api\/model-state$/.test(input.event)
    && typeof input.status === "number" && input.status >= 200 && input.status < 400;
}

/** Construct a new object from approved values only. Never serialize source text, paths, or payloads. */
export function diagnosticEvent(input: unknown): DiagnosticEvent | null {
  if (!input || typeof input !== "object") return null;
  const { t, level, scope, event, operationId, status, durationMs, exitCode, traceId, spanId, parentSpanId, inputCount, processedCount, failedCount, concurrencyLimit, addedCount, removedCount, failureCategory } = input as Partial<DiagnosticEvent>;
  if (typeof t !== "number" || !Number.isSafeInteger(t) || t <= 0 || t > 8.64e15
    || (level !== "debug" && level !== "info" && level !== "warn" && level !== "error")
    || typeof scope !== "string" || typeof event !== "string") return null;
  const api = /^(GET|POST|PUT|DELETE|PATCH) (\/api\/[a-z-]+)$/.exec(event);
  if (scope === "api" ? !api || !isDiagnosticRoute(api[2]) : !Object.hasOwn(diagnosticEvents, scope) || !diagnosticEvents[scope].includes(event)) {
    return null;
  }
  const result: DiagnosticEvent = { t, level, scope, event };
  if (typeof operationId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(operationId)) result.operationId = operationId;
  if (typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599) result.status = status;
  if (typeof durationMs === "number" && Number.isInteger(durationMs) && durationMs >= 0 && durationMs <= 86_400_000) result.durationMs = durationMs;
  if (typeof exitCode === "number" && Number.isSafeInteger(exitCode) && exitCode >= 0 && exitCode <= 0xffffffff) result.exitCode = exitCode;
  if (typeof traceId === "string" && /^[0-9a-f]{32}$/.test(traceId) && traceId !== "0".repeat(32)) result.traceId = traceId;
  if (typeof spanId === "string" && /^[0-9a-f]{16}$/.test(spanId) && spanId !== "0".repeat(16)) result.spanId = spanId;
  if (typeof parentSpanId === "string" && /^[0-9a-f]{16}$/.test(parentSpanId) && parentSpanId !== "0".repeat(16)) result.parentSpanId = parentSpanId;
  if (scope === "classify") {
    if (typeof inputCount === "number" && Number.isInteger(inputCount) && inputCount >= 0 && inputCount <= 20) result.inputCount = inputCount;
    if (typeof processedCount === "number" && Number.isInteger(processedCount) && processedCount >= 0 && processedCount <= 20) result.processedCount = processedCount;
    if (typeof failedCount === "number" && Number.isInteger(failedCount) && failedCount >= 0 && failedCount <= 20) result.failedCount = failedCount;
    if (typeof concurrencyLimit === "number" && Number.isInteger(concurrencyLimit) && concurrencyLimit >= 1 && concurrencyLimit <= 20) result.concurrencyLimit = concurrencyLimit;
    if (failureCategory && ["missing_input", "unavailable", "incomplete", "timeout", "authentication", "unknown"].includes(failureCategory)) result.failureCategory = failureCategory;
  }
  if (businessOperations.some(([, , s, e]) => s === scope && e === event) && failureCategory && ["invalid_input", "authentication", "permission_denied", "unavailable", "conflict", "unknown"].includes(failureCategory)) result.failureCategory = failureCategory;
  if (scope === "matching" && event === "links-changed") {
    if (typeof addedCount === "number" && Number.isInteger(addedCount) && addedCount >= 0 && addedCount <= 100_000) result.addedCount = addedCount;
    if (typeof removedCount === "number" && Number.isInteger(removedCount) && removedCount >= 0 && removedCount <= 100_000) result.removedCount = removedCount;
  }
  if (scope === "receipt-lines" && event === "added" && typeof addedCount === "number" && Number.isInteger(addedCount) && addedCount >= 0 && addedCount <= 100_000) result.addedCount = addedCount;
  return result;
}
