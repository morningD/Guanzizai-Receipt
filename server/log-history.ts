import { open, stat } from "node:fs/promises";
import path from "node:path";
import { displayLog } from "../src/log-display";

function matchesFilters(text: string, level?: string, query?: string, scope?: string) {
  const display = displayLog(text);
  let record: Record<string, unknown> = {};
  try { const value: unknown = JSON.parse(text); if (value && typeof value === "object" && !Array.isArray(value)) record = value as Record<string, unknown>; } catch { /* 旧日志可以按文本搜索 */ }
  if (level && !level.split(",").includes(display.severity)) return false;
  if (scope && record.scope !== scope) return false;
  if (query && !`${display.message} ${display.operationId} ${display.traceId} ${display.spanId} ${typeof record.event === "string" ? record.event : ""}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())) return false;
  return true;
}

function validateFilters(level?: string, query?: string, scope?: string) {
  if (level?.split(",").some((item) => !["DEBUG", "INFO", "WARN", "ERROR"].includes(item))) throw new Error("无效的日志等级");
  if (query && query.length > 120 || scope && !/^[a-z][a-z-]{0,39}$/.test(scope)) throw new Error("无效的日志筛选条件");
}

const sources = [
  { id: "developer", label: "开发日志", file: "developer.jsonl", developer: true },
  { id: "developer-previous", label: "开发日志 · 上一卷", file: "developer.jsonl.1", developer: true },
  { id: "legacy", label: "历史日志 · 旧版", file: "server.jsonl", developer: true },
  { id: "diagnostics", label: "脱敏诊断日志", file: "diagnostics.jsonl", developer: false },
  { id: "diagnostics-previous", label: "脱敏诊断日志 · 上一卷", file: "diagnostics.jsonl.1", developer: false },
  { id: "device", label: "设备操作日志", file: "diagnostics.jsonl", developer: false, device: true },
  { id: "device-previous", label: "设备操作日志 · 上一卷", file: "diagnostics.jsonl.1", developer: false, device: true },
] as const;

export function createLogHistory(root: string, developerMode: boolean, deviceRoot?: string) {
  const directory = path.join(root, ".guanzizai", "logs");
  const sourcePath = (source: typeof sources[number]) => "device" in source && source.device ? (deviceRoot ? path.join(deviceRoot, ".guanzizai", "logs", source.file) : null) : path.join(directory, source.file);
  const fileId = (info: { dev: number; ino: number; birthtimeMs: number }) => `${info.dev}:${info.ino}:${Math.round(info.birthtimeMs)}`;
  const displayLine = (line: Buffer) => line.length > 65536
    ? `${line.subarray(0, 65536).toString("utf8")}\n（单条记录过长，导出文件中包含完整内容）`
    : line.toString("utf8");
  function select(id: string) {
    const source = sources.find((item) => item.id === id && (!item.developer || developerMode));
    if (!source) throw new Error("日志来源无效");
    const file = sourcePath(source);
    if (!file) throw new Error("日志来源无效");
    return { ...source, path: file };
  }
  async function listStatus() {
    const result = [];
    let unavailable = false;
    for (const source of sources) {
      if (source.developer && !developerMode) continue;
      const file = sourcePath(source);
      if (!file) continue;
      try {
        const info = await stat(file);
        if (info.isFile()) result.push({ id: source.id, label: source.label, bytes: info.size, raw: source.developer });
        else unavailable = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") unavailable = true;
        else {
          // Windows 可能对父路径为普通文件的情况也返回 ENOENT。
          try { if (!(await stat(path.dirname(file))).isDirectory()) unavailable = true; }
          catch (parentError) { if ((parentError as NodeJS.ErrnoException).code !== "ENOENT") unavailable = true; }
        }
      }
    }
    return { sources: result, unavailable };
  }
  async function list() { return (await listStatus()).sources; }
  async function page(id: string, cursor?: number, level?: string, query?: string, scope?: string) {
    validateFilters(level, query, scope);
    const source = select(id);
    const file = await open(source.path, "r");
    try {
      const info = await file.stat();
      const end = cursor ?? info.size;
      if (!Number.isSafeInteger(end) || end < 0 || end > info.size) throw new Error("日志已变化，请刷新");
      const start = Math.max(0, end - 2 * 1024 * 1024);
      const buffer = Buffer.alloc(end - start);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
      if (bytesRead !== buffer.length) throw new Error("日志已变化，请刷新");
      const activeFile = id === "developer" || id === "diagnostics" || id === "device";
      const incompleteTail = cursor === undefined && activeFile && buffer.length > 0 && buffer[buffer.length - 1] !== 10;
      const lastNewline = incompleteTail ? buffer.lastIndexOf(10) : -1;
      const endOffset = incompleteTail ? (lastNewline >= 0 ? start + lastNewline + 1 : start) : end;
      const lines: Array<{ offset: number; text: string }> = [];
      let lineStart = start === 0 ? 0 : buffer.indexOf(10) + 1;
      if (start > 0 && lineStart === 0) return { entries: [], nextCursor: start || null, endOffset, fileId: fileId(info) };
      while (lineStart < buffer.length) {
        const endOfLine = buffer.indexOf(10, lineStart);
        if (endOfLine < 0 && incompleteTail) break;
        const lineEnd = endOfLine < 0 ? buffer.length : endOfLine;
        if (lineEnd > lineStart) {
          const text = displayLine(buffer.subarray(lineStart, lineEnd));
          if (matchesFilters(text, level, query, scope)) lines.push({ offset: start + lineStart, text });
        }
        if (endOfLine < 0) break;
        lineStart = endOfLine + 1;
      }
      const selected = lines.slice(-100);
      const nextCursor = selected.length ? (selected[0].offset || null) : (start || null);
      return { entries: selected.reverse().map(({ text }) => text), nextCursor, endOffset, fileId: fileId(info) };
    } finally {
      await file.close();
    }
  }
  async function since(id: string, offset: number, expectedFileId: string, level?: string, query?: string, scope?: string) {
    validateFilters(level, query, scope);
    const source = select(id);
    const file = await open(source.path, "r");
    try {
      const info = await file.stat();
      if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("无效的日志位置");
      if (expectedFileId !== fileId(info) || offset > info.size) return { reset: true, entries: [], endOffset: info.size, fileId: fileId(info) };
      const length = Math.min(info.size - offset, 2 * 1024 * 1024);
      if (!length) return { reset: false, entries: [], endOffset: offset, fileId: fileId(info) };
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await file.read(buffer, 0, length, offset);
      if (bytesRead !== length) throw new Error("日志已变化，请刷新");
      const lastNewline = buffer.lastIndexOf(10);
      if (lastNewline < 0) {
        if (length === 2 * 1024 * 1024) return { reset: true, entries: [], endOffset: info.size, fileId: fileId(info) };
        return { reset: false, entries: [], endOffset: offset, fileId: fileId(info) };
      }
      const entries: string[] = [];
      let start = 0;
      for (let end = buffer.indexOf(10); end >= 0 && end <= lastNewline; end = buffer.indexOf(10, start)) {
        if (end > start) { const line = displayLine(buffer.subarray(start, end)); if (matchesFilters(line, level, query, scope)) entries.push(line); }
        start = end + 1;
      }
      return { reset: false, entries, endOffset: offset + lastNewline + 1, fileId: fileId(info) };
    } finally {
      await file.close();
    }
  }
  async function trace(id: string, traceId: string) {
    select(id); // 先校验来源与当前模式权限。
    if (!/^[a-f0-9]{32}$/.test(traceId) || traceId === "0".repeat(32)) throw new Error("无效的链路编号");
    const base = id.endsWith("-previous") ? id.slice(0, -9) : id;
    const volumes = base === "legacy" ? [base] : [base, `${base}-previous`];
    const entries: string[] = [];
    const volumeIds = new Set<string>();
    let bytes = 0, truncated = false;
    outer: for (const volume of volumes) {
      let cursor: number | undefined;
      let identity: string | undefined;
      do {
        let result;
        try { result = await page(volume, cursor, undefined, traceId); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") break; throw error; }
        if (identity && identity !== result.fileId || !identity && volumeIds.has(result.fileId)) throw new Error("日志已轮转，请重试");
        if (!identity) volumeIds.add(result.fileId);
        identity = result.fileId;
        for (const line of result.entries) {
          let record: unknown;
          try { record = JSON.parse(line); } catch { continue; }
          if (!record || typeof record !== "object" || !("traceId" in record) || record.traceId !== traceId) continue;
          const size = Buffer.byteLength(line);
          if (entries.length >= 500 || bytes + size > 512 * 1024) { truncated = true; break outer; }
          entries.push(line); bytes += size;
        }
        cursor = result.nextCursor ?? undefined;
      } while (cursor !== undefined);
    }
    // 分页按新到旧读取；相同毫秒内先恢复文件顺序，再稳定按时间排序。
    entries.reverse();
    entries.sort((a, b) => {
      const time = (line: string) => { try { const value = JSON.parse(line).t; return typeof value === "number" ? value : 0; } catch { return 0; } };
      return time(a) - time(b);
    });
    return { entries, truncated };
  }
  return { list, listStatus, page, since, trace, select };
}
