import { context, createContextKey, trace, SpanStatusCode } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { TracerProvider } from "@opentelemetry/sdk-trace";

// 不注册 exporter 或自动采集器：链路标识只随现有本地日志保存。
const manager = new AsyncLocalStorageContextManager().enable();
context.setGlobalContextManager(manager);
const provider = new TracerProvider();
const tracer = provider.getTracer("guanzizai-receipt");
const parentKey = createContextKey("receipt.parent-span-id");

export function currentSpanIds() {
  const span = trace.getSpan(context.active())?.spanContext();
  const parentSpanId = context.active().getValue(parentKey);
  return span ? { traceId: span.traceId, spanId: span.spanId, ...(typeof parentSpanId === "string" ? { parentSpanId } : {}) } : {};
}

/** 只用于预先定义的内部事件，拒绝传入用户文本作为 span 名称。 */
export type LocalSpanName = "receipt.http.request" | "receipt.classification" | "receipt.classification.ai" | "receipt.treasury.poll" | "receipt.online-submit" | "receipt.elab-hc" | "receipt.elab-csf";
export type LocalSpan = { run<T>(fn: () => T): T; end(failed?: boolean): void };

/** 后台任务在 HTTP 响应之后才结束，独立维护它的上下文和生命周期。 */
export function beginLocalSpan(name: LocalSpanName, onEnd?: (result: { name: LocalSpanName; durationMs: number; failed: boolean }) => void): LocalSpan {
  const noop: LocalSpan = { run: (fn) => fn(), end: () => {} };
  let span;
  let next;
  try {
    const parent = trace.getSpan(context.active())?.spanContext().spanId;
    span = tracer.startSpan(name);
    next = trace.setSpan(context.active(), span);
    next = parent ? next.setValue(parentKey, parent) : next.deleteValue(parentKey);
  } catch { try { span?.end(); } catch { /* 遥测失败不影响业务 */ } return noop; }
  const started = Date.now();
  let ended = false;
  const run = <T>(fn: () => T): T => {
    let entered = false;
    try { return context.with(next, () => { entered = true; return fn(); }); }
    catch (error) { if (entered) throw error; return fn(); }
  };
  return { run, end: (failed = false) => {
    if (ended) return;
    ended = true;
    try { run(() => {
      try { if (failed) span.setStatus({ code: SpanStatusCode.ERROR }); span.end(); } catch { /* 遥测失败不影响业务 */ }
      try { onEnd?.({ name, durationMs: Math.max(0, Date.now() - started), failed }); } catch { /* 遥测失败不影响业务 */ }
    }); } catch { /* 遥测失败不影响业务 */ }
  } };
}
export function withLocalSpan<T>(name: LocalSpanName, run: () => T, onEnd?: (result: { name: LocalSpanName; durationMs: number; failed: boolean }) => void): T {
  let span;
  try { span = tracer.startSpan(name); }
  catch { return run(); }
  const started = Date.now();
  let parent: string | undefined;
  let next;
  try { parent = trace.getSpan(context.active())?.spanContext().spanId; next = trace.setSpan(context.active(), span); next = parent ? next.setValue(parentKey, parent) : next.deleteValue(parentKey); }
  catch { try { span.end(); } catch { /* 遥测失败不影响业务 */ } return run(); }
  let entered = false;
  try { return context.with(next, () => {
    entered = true;
    const finish = (failed: boolean) => {
      try { if (failed) span.setStatus({ code: SpanStatusCode.ERROR }); span.end(); } catch { /* 遥测失败不影响业务 */ }
      try { onEnd?.({ name, durationMs: Math.max(0, Date.now() - started), failed }); } catch { /* 遥测失败不影响业务 */ }
    };
    try {
      const result = run();
      if (result instanceof Promise) return result.then(
        (value) => { finish(false); return value; },
        (error) => { finish(true); throw error; },
      ) as T;
      finish(false);
      return result;
    } catch (error) {
      finish(true); throw error;
    }
  }); } catch (error) {
    if (entered) throw error;
    try { span.end(); } catch { /* 遥测失败不影响业务 */ }
    return run();
  }
}
