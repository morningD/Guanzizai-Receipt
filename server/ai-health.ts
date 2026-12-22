import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export type AiHealthSettings = { backend: string; model: string; apiBaseUrl: string; credential?: string };
export type AiObservation = { fingerprint: string; ok: boolean; at: number };
const writes = new Map<string, Promise<void>>();

export function aiHealthFingerprint(settings: AiHealthSettings): string {
  return createHash("sha256").update(JSON.stringify([settings.backend, settings.model.trim(), settings.backend === "api" ? settings.apiBaseUrl.trim().replace(/\/+$/, "") : "", settings.backend === "api" ? settings.credential ?? "" : ""])).digest("hex");
}
export function aiHealthFile(root: string, namespace = "default"): string {
  const scope = createHash("sha256").update(namespace).digest("hex").slice(0, 32);
  return path.join(root, ".guanzizai", "ai-health", `${scope}.json`);
}
export async function readAiObservation(file: string, settings: AiHealthSettings): Promise<AiObservation | null> {
  try {
    const value = JSON.parse(await readFile(file, "utf8")) as AiObservation;
    return value.fingerprint === aiHealthFingerprint(settings) && typeof value.ok === "boolean" && Number.isFinite(value.at) ? value : null;
  } catch { return null; }
}
export async function writeAiObservation(file: string, settings: AiHealthSettings, ok: boolean): Promise<void> {
  const value: AiObservation = { fingerprint: aiHealthFingerprint(settings), ok, at: Date.now() };
  const previous = writes.get(file) ?? Promise.resolve();
  const operation = previous.catch(() => undefined).then(async () => {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${randomUUID()}.tmp`;
    try { await writeFile(temporary, JSON.stringify(value), { mode: 0o600 }); await rename(temporary, file); }
    finally { await rm(temporary, { force: true }).catch(() => undefined); }
  });
  writes.set(file, operation);
  try { await operation; } finally { if (writes.get(file) === operation) writes.delete(file); }
}
export function aiHealthStatus(configured: boolean | null, observation: AiObservation | null) {
  if (configured === false) return "unconfigured";
  if (observation) return observation.ok ? "success" : "failed";
  return "unknown";
}
