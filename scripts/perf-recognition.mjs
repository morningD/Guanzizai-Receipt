#!/usr/bin/env node
/** Aggregate local diagnostic logs without copying message text or material details. */
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

function percentile(sorted, q) {
  return sorted.length ? sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)] : null;
}
export function summarizeRecognition(events) {
  const groups = new Map();
  for (const e of events) {
    if (e?.scope !== 'classify' || e.event !== 'completed' || !Number.isFinite(e.durationMs) || e.durationMs < 0) continue;
    const concurrency = Number.isInteger(e.concurrencyLimit) && e.concurrencyLimit > 0 ? e.concurrencyLimit : null;
    const inputCount = Number.isInteger(e.inputCount) && e.inputCount >= 0 ? e.inputCount : 0;
    const key = `${concurrency ?? 'unknown'}:${inputCount}`;
    const group = groups.get(key) ?? { concurrency, inputCount, durations: [], processed: 0, failed: 0 };
    group.durations.push(e.durationMs);
    group.processed += Number.isInteger(e.processedCount) ? e.processedCount : 0;
    group.failed += Number.isInteger(e.failedCount) ? e.failedCount : 0;
    groups.set(key, group);
  }
  return [...groups.values()].map(({ durations, ...group }) => {
    durations.sort((a,b)=>a-b);
    return { ...group, samples: durations.length, medianMs: percentile(durations, .5), p95Ms: percentile(durations, .95) };
  }).sort((a,b)=>(a.concurrency??0)-(b.concurrency??0) || a.inputCount-b.inputCount);
}
export function parseDiagnosticLines(text) {
  return text.split(/\r?\n/).flatMap((line) => { try { return line.trim() ? [JSON.parse(line)] : []; } catch { return []; } });
}
async function main() {
  const files = process.argv.slice(2);
  if (!files.length) throw new Error('用法：node scripts/perf-recognition.mjs <本地诊断日志.jsonl> [更多日志...]');
  const events = (await Promise.all(files.map(async (file) => parseDiagnosticLines(await readFile(file, 'utf8'))))).flat();
  process.stdout.write(JSON.stringify({ recognition: summarizeRecognition(events) }, null, 2) + '\n');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((error)=>{ process.stderr.write(`${error.message}\n`); process.exitCode=1; });
