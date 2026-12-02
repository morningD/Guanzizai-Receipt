import { appendFile, link, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createLogHistory } from "./log-history";

const directories: string[] = [];
async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), "receipt-log-history-"));
  directories.push(root);
  const directory = path.join(root, ".guanzizai", "logs");
  await mkdir(directory, { recursive: true });
  return { root, directory };
}
afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))); });

describe("历史日志", () => {
  it("按文件分页读取完整历史，并可读到较早记录", async () => {
    const { root, directory } = await setup();
    const lines = Array.from({ length: 250 }, (_, index) => JSON.stringify({ t: index, event: `示例-${index}` }));
    await writeFile(path.join(directory, "developer.jsonl"), lines.join("\n") + "\n");
    const history = createLogHistory(root, true);
    expect((await history.list()).map((item) => item.id)).toEqual(["developer"]);
    const newest = await history.page("developer");
    expect(newest.entries).toHaveLength(100);
    expect(JSON.parse(newest.entries[0]).event).toBe("示例-249");
    const older = await history.page("developer", newest.nextCursor!);
    expect(JSON.parse(older.entries[0]).event).toBe("示例-149");
    const oldest = await history.page("developer", older.nextCursor!);
    expect(oldest.entries).toHaveLength(50);
    expect(JSON.parse(oldest.entries.at(-1)!).event).toBe("示例-0");
    expect(oldest.nextCursor).toBeNull();
  });
  it("按等级跨页过滤，不遗漏早期匹配并保留旧版文本", async () => {
    const { root, directory } = await setup();
    const lines = Array.from({ length: 250 }, (_, index) => JSON.stringify({ level: index % 2 ? "error" : "info", index }));
    await writeFile(path.join(directory, "developer.jsonl"), "旧文本记录\n" + lines.join("\n") + "\n");
    const history = createLogHistory(root, true);
    const newest = await history.page("developer", undefined, "ERROR");
    expect(newest.entries).toHaveLength(100);
    const older = await history.page("developer", newest.nextCursor!, "ERROR");
    expect(older.entries).toHaveLength(25);
    expect([...newest.entries, ...older.entries].map((line) => JSON.parse(line).index)).toEqual(Array.from({ length: 125 }, (_, i) => 249 - i * 2));
    expect((await history.page("developer", undefined, "INFO")).entries.every((line) => JSON.parse(line).level === "info")).toBe(true);
    const combined = await history.page("developer", undefined, "WARN,ERROR");
    expect(combined.entries.every((line) => JSON.parse(line).level === "error")).toBe(true);
    await expect(history.page("developer", undefined, "INFO,OTHER")).rejects.toThrow();
  });
  it("发布模式仅允许诊断日志，开发模式可读取旧版日志", async () => {
    const { root, directory } = await setup();
    await writeFile(path.join(directory, "server.jsonl"), '{"event":"旧示例"}\n');
    await writeFile(path.join(directory, "diagnostics.jsonl"), '{"event":"诊断示例"}\n');
    expect((await createLogHistory(root, false).list()).map((source) => source.id)).toEqual(["diagnostics"]);
    expect(() => createLogHistory(root, false).select("legacy")).toThrow();
    expect((await createLogHistory(root, true).page("legacy")).entries).toHaveLength(1);
    expect(() => createLogHistory(root, true).select("../server.jsonl")).toThrow();
  });
  it("设备日志只来自明确指定的设备目录，保持用户日志分离", async () => {
    const user = await setup();
    const device = await setup();
    await writeFile(path.join(user.directory, "diagnostics.jsonl"), '{"event":"user"}\n');
    await writeFile(path.join(device.directory, "diagnostics.jsonl"), '{"event":"device"}\n');
    const history = createLogHistory(user.root, false, device.root);
    expect((await history.list()).map((source) => source.id)).toEqual(["diagnostics", "device"]);
    expect(JSON.parse((await history.page("device")).entries[0]).event).toBe("device");
    expect(JSON.parse((await history.page("diagnostics")).entries[0]).event).toBe("user");
    expect(() => createLogHistory(user.root, false).select("device")).toThrow();
  });
  it("部分目录不可读时仍展示可用来源并提示不完整", async () => {
    const user = await setup();
    const device = await setup();
    await rm(user.directory, { recursive: true });
    await writeFile(user.directory, "故障模拟");
    await writeFile(path.join(device.directory, "diagnostics.jsonl"), '{"event":"device"}\n');
    const result = await createLogHistory(user.root, true, device.root).listStatus();
    expect(result.unavailable).toBe(true);
    expect(result.sources.map((item) => item.id)).toEqual(["device"]);
  });
  it("日志路径被占用为目录时提示不可读取", async () => {
    const { root, directory } = await setup();
    await mkdir(path.join(directory, "diagnostics.jsonl"));
    const result = await createLogHistory(root, false).listStatus();
    expect(result.unavailable).toBe(true);
    expect(result.sources).toEqual([]);
  });
  it("跨读取块翻页时不遗漏或重复记录", async () => {
    const { root, directory } = await setup();
    const lines = Array.from({ length: 250 }, (_, index) => JSON.stringify({ index, detail: "测试".repeat(2500) }));
    await writeFile(path.join(directory, "developer.jsonl"), lines.join("\n") + "\n");
    const history = createLogHistory(root, true);
    const indexes: number[] = [];
    let cursor: number | null | undefined;
    do {
      const page = await history.page("developer", cursor ?? undefined);
      indexes.push(...page.entries.map((entry) => JSON.parse(entry).index));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(indexes).toEqual(Array.from({ length: 250 }, (_, index) => 249 - index));
  });
  it("读取新增完整记录，遇到文件轮转时提示刷新", async () => {
    const { root, directory } = await setup();
    const file = path.join(directory, "developer.jsonl");
    await writeFile(file, '{"event":"first"}\n');
    const history = createLogHistory(root, true);
    const initial = await history.page("developer");
    await appendFile(file, '{"event":"second"}');
    const incomplete = await history.since("developer", initial.endOffset, initial.fileId);
    expect(incomplete.entries).toEqual([]);
    expect(incomplete.endOffset).toBe(initial.endOffset);
    await appendFile(file, '\n{"event":"third"}\n');
    const appended = await history.since("developer", initial.endOffset, initial.fileId);
    expect(appended.entries.map((entry) => JSON.parse(entry).event)).toEqual(["second", "third"]);
    await rename(file, file + ".1");
    await writeFile(file, '{"event":"new"}\n');
    expect((await history.since("developer", appended.endOffset, appended.fileId)).reset).toBe(true);
  });
  it("跨历史分页按中文摘要、链路编号与模块搜索，并过滤新记录", async () => {
    const { root, directory } = await setup();
    const file = path.join(directory, "developer.jsonl");
    const first = { level: "error", scope: "classify", event: "failed", traceId: "abcd1234" };
    const other = { level: "info", scope: "api", event: "GET /api/model-state" };
    await writeFile(file, [first, ...Array.from({ length: 240 }, () => other)].map((item) => JSON.stringify(item)).join("\n") + "\n");
    const history = createLogHistory(root, true);
    const page = await history.page("developer", undefined, "ERROR", "识别失败", "classify");
    expect(page.entries.map((line) => JSON.parse(line))).toEqual([first]);
    expect((await history.page("developer", undefined, undefined, "abcd1234")).entries).toHaveLength(1);
    await appendFile(file, JSON.stringify(other) + "\n" + JSON.stringify(first) + "\n");
    expect((await history.since("developer", page.endOffset, page.fileId, "ERROR", "识别", "classify")).entries).toHaveLength(1);
    await expect(history.page("developer", undefined, undefined, "x".repeat(121))).rejects.toThrow();
  });
  it("链路跨当前卷和上一卷读取，但不混入其他用户或其他日志来源", async () => {
    const user = await setup();
    const other = await setup();
    const id = "12345678901234567890123456789012";
    const make = (t: number, traceId = id) => JSON.stringify({ t, traceId, scope: "classify", event: "started" });
    await writeFile(path.join(user.directory, "diagnostics.jsonl.1"), make(1) + "\n" + make(2, "f".repeat(32)) + "\n");
    await writeFile(path.join(user.directory, "diagnostics.jsonl"), make(3) + "\n");
    await writeFile(path.join(user.directory, "developer.jsonl"), make(4) + "\n");
    await writeFile(path.join(other.directory, "diagnostics.jsonl"), make(5) + "\n");
    const history = createLogHistory(user.root, true);
    expect((await history.trace("diagnostics", id)).entries.map((line) => JSON.parse(line).t)).toEqual([1, 3]);
    expect((await history.trace("diagnostics-previous", id)).entries.map((line) => JSON.parse(line).t)).toEqual([1, 3]);
    await expect(history.trace("diagnostics", "../secret")).rejects.toThrow();
    await expect(createLogHistory(user.root, false).trace("developer", id)).rejects.toThrow();
  });
  it("链路记录过多时限制响应大小并明确标记截断", async () => {
    const { root, directory } = await setup();
    const traceId = "a".repeat(32);
    await writeFile(path.join(directory, "diagnostics.jsonl"), Array.from({ length: 510 }, (_, t) => JSON.stringify({ t, traceId })).join("\n") + "\n");
    const result = await createLogHistory(root, false).trace("diagnostics", traceId);
    expect(result.entries).toHaveLength(500);
    expect(result.truncated).toBe(true);
    expect(JSON.parse(result.entries[0]).t).toBe(10);
    expect(JSON.parse(result.entries.at(-1)!).t).toBe(509);
  });
  it("同一毫秒的步骤仍保持文件写入顺序", async () => {
    const { root, directory } = await setup();
    const traceId = "b".repeat(32);
    await writeFile(path.join(directory, "diagnostics.jsonl"), ["started", "completed"].map((event) => JSON.stringify({ t: 123, traceId, event })).join("\n") + "\n");
    expect((await createLogHistory(root, false).trace("diagnostics", traceId)).entries.map((line) => JSON.parse(line).event)).toEqual(["started", "completed"]);
  });
  it.skipIf(process.platform === "win32")("两卷指向同一个文件时提示重试而不重复展示", async () => {
    const { root, directory } = await setup();
    const file = path.join(directory, "diagnostics.jsonl");
    await writeFile(file, JSON.stringify({ t: 1, traceId: "c".repeat(32) }) + "\n");
    await link(file, file + ".1");
    await expect(createLogHistory(root, false).trace("diagnostics", "c".repeat(32))).rejects.toThrow("轮转");
  });
  it("首次读取遇到未写完的行时，完成后仍能收到完整内容", async () => {
    const { root, directory } = await setup();
    const file = path.join(directory, "developer.jsonl");
    await writeFile(file, '{"event":"first"}\n{"event":"unfinished');
    const history = createLogHistory(root, true);
    const initial = await history.page("developer");
    expect(initial.entries.map((entry) => JSON.parse(entry).event)).toEqual(["first"]);
    await appendFile(file, '"}\n');
    const update = await history.since("developer", initial.endOffset, initial.fileId);
    expect(update.entries.map((entry) => JSON.parse(entry).event)).toEqual(["unfinished"]);
  });
});
