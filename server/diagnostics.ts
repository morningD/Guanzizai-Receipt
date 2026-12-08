import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { context, SeverityNumber } from "@opentelemetry/api";
import { LoggerProvider, type LogRecordProcessor } from "@opentelemetry/sdk-logs";
import { defaultDeveloperLogSettings, developerLogLevels, parseDeveloperLogSettings, type DeveloperLogSettings } from "../src/log-settings";
import { businessOperation, businessOperationForEvent } from "../src/business-log";
import { version } from "../package.json";
import { diagnosticEvent, diagnosticHeader, diagnosticLimit, isDiagnosticRoute, isRoutineModelRequest, type DiagnosticEvent, type TraceEntry } from "../src/trace";
import { beginLocalSpan, currentSpanIds, withLocalSpan, type LocalSpanName } from "./telemetry";

type TraceInput = Omit<TraceEntry, "id" | "t">;
const pollingPaths = new Set(["/api/printers", "/api/treasury-pulse", "/api/model-state"]);
const detailEvents = new Set(["meta.merged-put", "model-state.stale-merge", "model-state.stale-merge-enter"]);
const taskLabels = new Set(["自动归类", "双写保护", "归类元数据", "手工标注字段", "线上递交", "elab前置单", "AI 搜索引用", "劳务费"]);

async function fileSize(file: string) {
  return stat(file).then((entry) => entry.size, (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return 0;
    throw error;
  });
}

async function appendRotating(file: string, line: string, limit: number) {
  const bytes = Buffer.byteLength(line);
  if (bytes > limit) throw new Error("日志记录超过分卷容量");
  const size = await fileSize(file);
  if (size + bytes > limit) {
    await rm(file + ".1", { force: true });
    if (size > limit) await rm(file, { force: true });
    else await rename(file, file + ".1");
  }
  await appendFile(file, line, { encoding: "utf8", mode: 0o600 });
}

export function createDiagnostics(root: string, maxBytes = 512 * 1024, developerMode = false, maxQueue = 1000) {
  const directory = path.join(root, ".guanzizai", "logs");
  const current = path.join(directory, "diagnostics.jsonl");
  const previous = current + ".1";
  const developerFile = path.join(directory, "developer.jsonl");
  const settingsFile = path.join(directory, "developer-settings.json");
  const limitPerFile = (settings: DeveloperLogSettings) => settings.maxMiB * 512 * 1024;
  const developerSettings = developerMode ? readFile(settingsFile, "utf8")
    .then((raw) => parseDeveloperLogSettings(JSON.parse(raw)) ?? defaultDeveloperLogSettings)
    .catch(() => defaultDeveloperLogSettings) : null;
  let settings = developerSettings;
  const operation = new AsyncLocalStorage<string>();
  let pending = Promise.resolve();
  let queued = 0;
  let lost = 0;
  let diagnosticWriteFailed = false;
  let developerWriteFailed = false;

  function enqueue(input: TraceInput, t: number, operationId: string | undefined, spanIds: ReturnType<typeof currentSpanIds>) {
    const event = isRoutineModelRequest(input) ? null : diagnosticEvent({ ...input, t, operationId, ...spanIds });
    if (!event && !developerMode) return;
    if (queued >= maxQueue) { lost++; return; }
    queued++;
    pending = pending.then(async () => {
      let failed = false;
      if (event) {
        try { await mkdir(directory, { recursive: true }); await appendRotating(current, JSON.stringify(event) + "\n", maxBytes); diagnosticWriteFailed = false; }
        catch { diagnosticWriteFailed = true; failed = true; }
      }
      if (settings) {
        try {
          const config = await settings;
          if (developerLogLevels.indexOf(input.level) >= developerLogLevels.indexOf(config.level)) {
            const { scope, event: name, level, status, durationMs, exitCode, detail, task } = input;
            const local = {
              t, scope, event: name, level, operationId, ...spanIds, status, durationMs, exitCode,
              ...(scope === "classify" ? { inputCount: event?.inputCount, processedCount: event?.processedCount, failedCount: event?.failedCount, concurrencyLimit: event?.concurrencyLimit, failureCategory: event?.failureCategory } : {}),
              ...(scope === "matching" ? { addedCount: event?.addedCount, removedCount: event?.removedCount } : {}),
              ...(scope === "receipt-lines" && name === "added" ? { addedCount: event?.addedCount } : {}),
              ...(businessOperationForEvent(scope, name) ? { failureCategory: event?.failureCategory } : {}),
              ...(scope === "print" && name === "dnssd.resolve" ? { discoveryResult: input.discoveryResult } : {}),
              detail: detailEvents.has(`${scope}.${name}`) ? detail?.slice(0, 300) : undefined,
              task: task && taskLabels.has(task) ? task : undefined,
            };
            await mkdir(directory, { recursive: true });
            await appendRotating(developerFile, JSON.stringify(local) + "\n", limitPerFile(config));
            developerWriteFailed = false;
          }
        } catch { developerWriteFailed = true; failed = true; }
      }
      if (failed) lost++;
    }).catch(() => { lost++; diagnosticWriteFailed = true; }).finally(() => { queued--; });
  }

  // 每个工作空间拥有独立处理器；只接收本地、经过字段筛选的事件，不配置远程导出器。
  const processor: LogRecordProcessor = {
    onEmit(log) {
      const a = log.attributes;
      if (typeof a.scope !== "string" || typeof a.event !== "string" || typeof a.level !== "string") return;
      const input = {
        scope: a.scope, event: a.event, level: a.level,
        ...(typeof a.status === "number" ? { status: a.status } : {}),
        ...(typeof a.durationMs === "number" ? { durationMs: a.durationMs } : {}),
        ...(typeof a.exitCode === "number" ? { exitCode: a.exitCode } : {}),
        ...(typeof a.detail === "string" ? { detail: a.detail } : {}),
        ...(typeof a.task === "string" ? { task: a.task } : {}),
        ...(typeof a.inputCount === "number" ? { inputCount: a.inputCount } : {}),
        ...(typeof a.processedCount === "number" ? { processedCount: a.processedCount } : {}),
        ...(typeof a.failedCount === "number" ? { failedCount: a.failedCount } : {}),
        ...(typeof a.concurrencyLimit === "number" ? { concurrencyLimit: a.concurrencyLimit } : {}),
        ...(typeof a.addedCount === "number" ? { addedCount: a.addedCount } : {}),
        ...(typeof a.removedCount === "number" ? { removedCount: a.removedCount } : {}),
        ...(typeof a.failureCategory === "string" ? { failureCategory: a.failureCategory } : {}),
        ...(typeof a.discoveryResult === "string" ? { discoveryResult: a.discoveryResult } : {}),
      } as TraceInput;
      const spanIds = log.spanContext ? { traceId: log.spanContext.traceId, spanId: log.spanContext.spanId, ...(typeof a.parentSpanId === "string" ? { parentSpanId: a.parentSpanId } : {}) } : {};
      enqueue(input, Math.floor(log.hrTime[0] * 1000 + log.hrTime[1] / 1e6), typeof a.operationId === "string" ? a.operationId : undefined, spanIds);
    },
    forceFlush: () => pending,
    shutdown: () => pending,
  };
  const logProvider = new LoggerProvider({ processors: [processor] });
  const logger = logProvider.getLogger("guanzizai-receipt");
  const severities = { debug: SeverityNumber.DEBUG, info: SeverityNumber.INFO, warn: SeverityNumber.WARN, error: SeverityNumber.ERROR } as const;

  function record(input: TraceInput) {
    const { scope, event, level, status, durationMs, exitCode, inputCount, processedCount, failedCount, concurrencyLimit, addedCount, removedCount, failureCategory, detail, task } = input;
    const discoveryResult = scope === "print" && event === "dnssd.resolve" && input.discoveryResult && ["resolved", "timeout", "invalid_address", "unavailable"].includes(input.discoveryResult) ? input.discoveryResult : undefined;
    const spanIds = currentSpanIds();
    const explicitId = input.scope === "data-library" && typeof input.operationId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(input.operationId) ? input.operationId : undefined;
    const operationId = operation.getStore() ?? explicitId;
    try {
      logger.emit({
        eventName: `${scope}.${event}`, severityText: level.toUpperCase(), severityNumber: severities[level], body: `${scope}.${event}`,
        attributes: {
          scope, event, level, status, durationMs, exitCode, inputCount, processedCount, failedCount, concurrencyLimit, addedCount, removedCount, failureCategory, discoveryResult, operationId,
          parentSpanId: "parentSpanId" in spanIds ? spanIds.parentSpanId : undefined,
          detail: detailEvents.has(`${scope}.${event}`) ? detail?.slice(0, 300) : undefined,
          task: task && taskLabels.has(task) ? task : undefined,
        },
      });
    } catch { lost++; diagnosticWriteFailed = true; }
  }

  function saveSettings(value: DeveloperLogSettings) {
    const result = pending.then(async () => {
      if (!developerMode) throw new Error("仅开发模式可修改日志设置");
      await mkdir(directory, { recursive: true });
      const temporary = path.join(directory, `settings-${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, JSON.stringify(value) + "\n", { mode: 0o600 });
        await rename(temporary, settingsFile);
      } finally {
        await rm(temporary, { force: true });
      }
      settings = Promise.resolve(value);
      const limit = limitPerFile(value);
      for (const file of [developerFile, developerFile + ".1"]) {
        if (await fileSize(file) > limit) await rm(file, { force: true });
      }
      return value;
    });
    pending = result.then(() => undefined, () => undefined);
    return result;
  }

  function track<T>(request: IncomingMessage, response: ServerResponse, pathname: string, run: () => T): T {
    const diagnosticRoute = isDiagnosticRoute(pathname);
    const localApi = developerMode && /^\/api\/[a-z-]+$/.test(pathname)
      && pathname !== "/api/diagnostics" && pathname !== "/api/log-settings" && pathname !== "/api/client-log" && !pathname.startsWith("/api/log-history");
    if (!diagnosticRoute && !localApi && !businessOperation(request.method, pathname)) return run();
    const started = Date.now();
    const id = randomUUID();
    response.setHeader(diagnosticHeader, id);
    return withLocalSpan("receipt.http.request", () => operation.run(id, () => {
      const finish = context.bind(context.active(), (status?: number) => operation.run(id, () => record({
        level: status == null || status >= 500 ? "error" : status >= 400 ? "warn"
          : !diagnosticRoute || pollingPaths.has(pathname) && request.method === "GET" ? "debug" : "info",
        scope: "api", event: `${request.method ?? "GET"} ${pathname}`,
        status, durationMs: Math.max(0, Date.now() - started),
      })));
      response.once("finish", () => finish(response.statusCode));
      response.once("close", () => { if (!response.writableFinished) finish(); });
      return run();
    }));
  }

  function report() {
    const result = pending.then(async () => {
      const events: DiagnosticEvent[] = [];
      let incomplete = false;
      for (const file of [previous, current]) {
        try {
          if ((await stat(file)).size > maxBytes) { incomplete = true; continue; }
          const content = await readFile(file, "utf8");
          for (const line of content.trim().split("\n")) {
            if (!line.trim()) continue;
            try {
              const event = diagnosticEvent(JSON.parse(line));
              if (event && !isRoutineModelRequest(event)) events.push(event);
            } catch { incomplete = true; }
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") incomplete = true;
        }
      }
      return { schemaVersion: 1, version, platform: process.platform, arch: process.arch, events: events.slice(-diagnosticLimit), incomplete };
    });
    pending = result.then(() => undefined, () => undefined);
    return result;
  }

  function span<T>(name: Exclude<LocalSpanName, "receipt.http.request">, run: () => T): T {
    return withLocalSpan(name, run, ({ durationMs, failed }) => record({
      level: failed ? "error" : "info", scope: "span", event: name, durationMs,
    }));
  }

  function beginSpan(name: Exclude<LocalSpanName, "receipt.http.request">) {
    return beginLocalSpan(name, ({ durationMs, failed }) => record({ level: failed ? "error" : "info", scope: "span", event: name, durationMs }));
  }

  return { record, track, span, beginSpan, report, saveSettings, flush: () => logProvider.forceFlush(), getSettings: () => pending.then(() => settings), health: () => ({ writeFailed: diagnosticWriteFailed || developerWriteFailed, lost }) };
}
