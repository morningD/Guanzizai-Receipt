import { mkdtemp, mkdir, readdir, readFile, rm, stat, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LoggerProvider } from "@opentelemetry/sdk-logs";
import { createDiagnostics } from "./diagnostics";
import { diagnosticEvent } from "../src/trace";
import { withLocalSpan } from "./telemetry";

let root: string;
const privateText = "姓名示例 /Users/示例/票据.pdf session=虚构令牌 12345-123456-12345";

beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "receipt-diagnostics-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe("diagnostics", () => {
  it("轮转串行写入，可跨重启读取，旧版原始日志不进入诊断", async () => {
    const directory = path.join(root, ".guanzizai", "logs");
    await mkdir(directory, { recursive: true });
    const legacy = path.join(directory, "server.jsonl");
    await writeFile(legacy, privateText);
    const diagnostics = createDiagnostics(root, 512);
    for (let index = 0; index < 25; index++) {
      diagnostics.record({ level: "error", scope: "classify", event: "failed", durationMs: index, detail: privateText, task: privateText, data: { secret: privateText } });
    }
    const first = await diagnostics.report();
    expect(first.events.at(-1)?.durationMs).toBe(24);
    expect(first.events[0].durationMs).toBeGreaterThan(0);
    for (const name of (await readdir(directory)).filter((name) => name !== "server.jsonl")) {
      expect((await stat(path.join(directory, name))).size).toBeLessThanOrEqual(512);
      expect(await readFile(path.join(directory, name), "utf8")).not.toContain(privateText);
    }
    const reopened = createDiagnostics(root, 512);
    expect(await reopened.report()).toEqual(first);
    expect(await readFile(legacy, "utf8")).toBe(privateText);
  });

  it("开发日志按等级保存且与脱敏导出隔离，设置跨重启生效", async () => {
    const diagnostics = createDiagnostics(root, undefined, true);
    const directory = path.join(root, ".guanzizai", "logs");
    const developer = path.join(directory, "developer.jsonl");
    expect(await diagnostics.getSettings()).toEqual({ level: "debug", maxMiB: 64 });
    diagnostics.record({ level: "debug", scope: "model-state", event: "stale-merge-enter", detail: "previous 证据 1 incoming 证据 2" });
    diagnostics.record({ level: "info", scope: "online-submit", event: "log", detail: privateText });
    await diagnostics.saveSettings({ level: "warn", maxMiB: 4 });
    diagnostics.record({ level: "info", scope: "print", event: "lp.done" });
    diagnostics.record({ level: "warn", scope: "print", event: "lp.unconfirmed" });
    const { events } = await diagnostics.report();
    const raw = await readFile(developer, "utf8");
    expect(raw).toContain("previous 证据 1");
    expect(raw).toContain("lp.unconfirmed");
    expect(raw).not.toContain("lp.done");
    expect(raw).not.toContain(privateText);
    expect(events.map((event) => event.event)).toEqual(["lp.done", "lp.unconfirmed"]);
    const reopened = createDiagnostics(root, undefined, true);
    expect(await reopened.getSettings()).toEqual({ level: "warn", maxMiB: 4 });
    await truncate(developer, 1024 * 1024);
    await writeFile(developer + ".1", "保留此小分卷");
    await reopened.saveSettings({ level: "off", maxMiB: 1 });
    await expect(stat(developer)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(developer + ".1", "utf8")).toBe("保留此小分卷");
    reopened.record({ level: "error", scope: "print", event: "lp.fail" });
    expect((await reopened.report()).events.at(-1)?.event).toBe("lp.fail");
    await expect(stat(developer)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("拒绝自由文本、查询参数和格式不合法的关联号", () => {
    const t = Date.now();
    expect(diagnosticEvent({ t, level: "error", scope: "ui", event: privateText })).toBeNull();
    expect(diagnosticEvent({ t, level: "error", scope: "api", event: "POST /api/import?token=" + privateText })).toBeNull();
    expect(diagnosticEvent({ t, level: "error", scope: "constructor", event: "failed" })).toBeNull();
    expect(diagnosticEvent({ t, level: "error", scope: "api", event: "POST /api/import", operationId: privateText, durationMs: -1, status: 400, detail: privateText }))
      .toEqual({ t, level: "error", scope: "api", event: "POST /api/import", status: 400 });
  });
  it("打印机发现只记录受控结果，诊断导出不包含设备信息", async () => {
    const diagnostics = createDiagnostics(root, undefined, true);
    diagnostics.record({ level: "debug", scope: "print", event: "dnssd.resolve", discoveryResult: "timeout", durationMs: 3000, detail: privateText });
    diagnostics.record({ level: "debug", scope: "print", event: "dnssd.resolve", discoveryResult: privateText as "timeout", detail: privateText });
    const report = await diagnostics.report();
    const raw = await readFile(path.join(root, ".guanzizai/logs/developer.jsonl"), "utf8");
    const records = raw.trim().split("\n").map((line) => JSON.parse(line));
    expect(records[0]).toMatchObject({ discoveryResult: "timeout", durationMs: 3000 });
    expect(records[1].discoveryResult).toBeUndefined();
    expect(raw).not.toContain(privateText);
    expect(JSON.stringify(report)).not.toContain(privateText);
    expect(report.events.some((event) => event.event === "dnssd.resolve")).toBe(false);
  });
  it("报账单登记失败能进入脱敏反馈而不会包含错误原文", async () => {
    const diagnostics = createDiagnostics(root, undefined, true);
    diagnostics.record({ level: "error", scope: "elab-csf", event: "bill-registration-failed", detail: privateText });
    diagnostics.record({ level: "error", scope: "online-submit", event: "bill-unregistration-failed", detail: privateText });
    const report = await diagnostics.report();
    expect(report.events.map((item) => item.event)).toEqual(["bill-registration-failed", "bill-unregistration-failed"]);
    expect(JSON.stringify(report)).not.toContain(privateText);
  });
  it("日志窗口轮询不会不断产生新的开发日志", async () => {
    const diagnostics = createDiagnostics(root, undefined, true);
    const request = { method: "GET" } as IncomingMessage;
    const response = Object.assign(new EventEmitter(), { setHeader: () => undefined, statusCode: 200, writableFinished: true }) as unknown as ServerResponse;
    expect(diagnostics.track(request, response, "/api/log-history", () => "ok")).toBe("ok");
    response.emit("finish");
    await diagnostics.report();
    await expect(stat(path.join(root, ".guanzizai/logs/developer.jsonl"))).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("反馈诊断跳过成功的自动模型读写，保留失败及完整开发日志", async () => {
    const diagnostics = createDiagnostics(root, undefined, true);
    for (const [event, status] of [["GET /api/model-state", 200], ["PUT /api/model-state", 200], ["PUT /api/model-state", 500]] as const) {
      diagnostics.record({ level: status >= 400 ? "error" : "info", scope: "api", event, status });
    }
    const report = await diagnostics.report();
    expect(report.events.map((event) => event.status)).toEqual([500]);
    const raw = (await readFile(path.join(root, ".guanzizai/logs/developer.jsonl"), "utf8")).trim().split("\n");
    expect(raw.map((line) => JSON.parse(line).status)).toEqual([200, 200, 500]);
  });
  it("导出时过滤旧的重复读写，仍可找到更早的故障", async () => {
    const directory = path.join(root, ".guanzizai/logs");
    await mkdir(directory, { recursive: true });
    const failure = { t: Date.now(), level: "error", scope: "classify", event: "failed" };
    const routine = { t: Date.now(), level: "debug", scope: "api", event: "GET /api/model-state", status: 200 };
    await writeFile(path.join(directory, "diagnostics.jsonl"), [failure, ...Array(250).fill(routine)].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    expect((await createDiagnostics(root).report()).events).toEqual([failure]);
  });
  it("诊断文件损坏或不可读时保留其他可用记录并标记不完整", async () => {
    const directory = path.join(root, ".guanzizai/logs");
    await mkdir(path.join(directory, "diagnostics.jsonl.1"), { recursive: true });
    const failure = { t: Date.now(), level: "error", scope: "classify", event: "failed" };
    await writeFile(path.join(directory, "diagnostics.jsonl"), JSON.stringify(failure) + "\n{unfinished\n");
    const report = await createDiagnostics(root).report();
    expect(report.incomplete).toBe(true);
    expect(report.events).toEqual([failure]);
    expect(JSON.stringify(report)).not.toContain(directory);
  });
  it("并发用户的识别链路保持隔离，字段使用白名单", async () => {
    const one = createDiagnostics(path.join(root, "one"));
    const two = createDiagnostics(path.join(root, "two"));
    const run = async (diagnostics: typeof one, count: number) => {
      const request = { method: "POST" } as IncomingMessage;
      const response = Object.assign(new EventEmitter(), { setHeader: () => undefined, statusCode: 202, writableFinished: true }) as unknown as ServerResponse;
      await diagnostics.track(request, response, "/api/auto-classify", async () => {
        await withLocalSpan("receipt.classification", async () => {
          diagnostics.record({ level: "info", scope: "classify", event: "started", inputCount: count, detail: privateText });
          await new Promise((resolve) => setTimeout(resolve, count));
          diagnostics.record({ level: "error", scope: "classify", event: "failed", inputCount: count, failureCategory: "timeout", detail: privateText });
        });
        response.emit("finish");
      });
      return (await diagnostics.report()).events;
    };
    const [first, second] = await Promise.all([run(one, 1), run(two, 2)]);
    for (const [events, count] of [[first, 1], [second, 2]] as const) {
      const started = events.find((event) => event.event === "started")!;
      const failed = events.find((event) => event.event === "failed")!;
      const request = events.find((event) => event.scope === "api")!;
      expect(started.inputCount).toBe(count);
      expect(failed.failureCategory).toBe("timeout");
      expect(started.traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(failed.traceId).toBe(started.traceId);
      expect(failed.spanId).toBe(started.spanId);
      expect(request.traceId).toBe(started.traceId);
      expect(request.spanId).not.toBe(started.spanId);
      expect(started.parentSpanId).toBe(request.spanId);
      expect(JSON.stringify(events)).not.toContain(privateText);
    }
    expect(first[0].traceId).not.toBe(second[0].traceId);
  });
  it("写入失败与队列溢出可见，恢复写入后保留丢失计数", async () => {
    const privateRoot = path.join(root, ".guanzizai");
    await mkdir(privateRoot, { recursive: true });
    await writeFile(path.join(privateRoot, "logs"), "not a directory");
    const diagnostics = createDiagnostics(root, undefined, false, 1);
    const event = { level: "error" as const, scope: "classify", event: "failed" };
    diagnostics.record(event);
    diagnostics.record(event);
    await diagnostics.getSettings();
    expect(diagnostics.health()).toEqual({ writeFailed: true, lost: 2 });
    await rm(path.join(privateRoot, "logs"));
    diagnostics.record(event);
    await diagnostics.getSettings();
    expect(diagnostics.health()).toEqual({ writeFailed: false, lost: 2 });
    expect((await diagnostics.report()).events).toHaveLength(1);
  });
  it("开发日志写入失败不会被诊断日志的成功写入掩盖", async () => {
    const directory = path.join(root, ".guanzizai/logs");
    await mkdir(path.join(directory, "developer.jsonl"), { recursive: true });
    const diagnostics = createDiagnostics(root, undefined, true);
    diagnostics.record({ level: "error", scope: "classify", event: "failed" });
    await diagnostics.flush();
    expect(diagnostics.health()).toEqual({ writeFailed: true, lost: 1 });
    await diagnostics.saveSettings({ level: "error", maxMiB: 64 });
    diagnostics.record({ level: "info", scope: "import", event: "started" });
    await diagnostics.flush();
    expect(diagnostics.health()).toEqual({ writeFailed: true, lost: 1 });
    await rm(path.join(directory, "developer.jsonl"), { recursive: true });
    diagnostics.record({ level: "error", scope: "classify", event: "failed" });
    await diagnostics.flush();
    expect(diagnostics.health()).toEqual({ writeFailed: false, lost: 1 });
  });
  it("OpenTelemetry 日志刷新会等待用户空间的本地写入", async () => {
    const diagnostics = createDiagnostics(root);
    diagnostics.record({ level: "error", scope: "classify", event: "failed", failureCategory: "timeout" });
    await diagnostics.flush();
    const line = JSON.parse((await readFile(path.join(root, ".guanzizai/logs/diagnostics.jsonl"), "utf8")).trim());
    expect(line).toMatchObject({ scope: "classify", event: "failed", failureCategory: "timeout" });
  });
  it("经 OpenTelemetry Logs SDK 发送结构化事件前移除自由文本", async () => {
    const getLogger = vi.spyOn(LoggerProvider.prototype, "getLogger");
    try {
      const diagnostics = createDiagnostics(root, undefined, true);
      const logger = getLogger.mock.results.at(-1)?.value;
      expect(logger).toBeDefined();
      const emit = vi.spyOn(logger!, "emit");
      diagnostics.record({ level: "error", scope: "classify", event: "failed", detail: privateText, task: privateText, data: { secret: privateText }, failureCategory: "timeout" });
      expect(emit).toHaveBeenCalledOnce();
      expect(emit.mock.calls[0][0]).toMatchObject({ eventName: "classify.failed", severityText: "ERROR", attributes: { failureCategory: "timeout" } });
      expect(JSON.stringify(emit.mock.calls)).not.toContain(privateText);
      await diagnostics.flush();
    } finally { getLogger.mockRestore(); }
  });
  it("设置 OTLP 环境变量也不会向网络发送本地日志", async () => {
    let requests = 0;
    const collector = createServer((_request, response) => { requests++; response.writeHead(200).end(); });
    await new Promise<void>((resolve) => collector.listen(0, "127.0.0.1", resolve));
    const address = collector.address();
    if (!address || typeof address === "string") throw new Error("测试监听器不可用");
    const previous = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = `http://127.0.0.1:${address.port}`;
    try {
      const diagnostics = createDiagnostics(root);
      await diagnostics.span("receipt.classification", async () => {
        diagnostics.record({ level: "error", scope: "classify", event: "failed" });
      });
      await diagnostics.flush();
      expect(requests).toBe(0);
    } finally {
      if (previous === undefined) delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
      else process.env.OTEL_EXPORTER_OTLP_ENDPOINT = previous;
      await new Promise<void>((resolve, reject) => collector.close((error) => error ? reject(error) : resolve()));
    }
  });
  it("设备备份事件可使用经过校验的跨重启操作编号", async () => {
    const diagnostics = createDiagnostics(root);
    const id = "2f0f3f34-1234-4567-8123-123456789abc";
    diagnostics.record({ level: "info", scope: "data-library", event: "backup.scheduled", operationId: id, detail: privateText });
    diagnostics.record({ level: "info", scope: "data-library", event: "backup.completed", operationId: id, detail: privateText });
    diagnostics.record({ level: "info", scope: "data-library", event: "restore.failed", operationId: privateText });
    const events = (await diagnostics.report()).events;
    expect(events.map((event) => event.operationId)).toEqual([id, id, undefined]);
    expect(JSON.stringify(events)).not.toContain(privateText);
  });
});
