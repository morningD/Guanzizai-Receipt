import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { normalizeUserSettings, type UserSettings } from "../src/settings";
import { normalizeFirstRunInput } from "../src/first-run";

const defaultProfile = "profile-default";
function checkedProfile(profileId: string) {
  if (profileId !== defaultProfile && !/^user-[a-z0-9-]+$/.test(profileId)) throw new Error("无效的用户资料");
  return profileId;
}

export function createSettingsStore(root: string) {
  const file = path.join(root, ".guanzizai", "first-run.json");
  let pending: Promise<unknown> = Promise.resolve();

  async function readDocument(): Promise<Record<string, unknown> | null> {
    try {
      const value: unknown = JSON.parse(await readFile(file, "utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("投递设置格式无效");
      const document = value as Record<string, unknown>;
      if (document.settingsVersion !== undefined && document.settingsVersion !== 1 && document.settingsVersion !== 2) throw new Error("投递设置版本不受支持");
      if (document.settingsVersion === 2 && (!document.profiles || typeof document.profiles !== "object" || Array.isArray(document.profiles))) throw new Error("投递设置格式无效");
      return document;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  function profileSettings(document: Record<string, unknown> | null, profileId: string): UserSettings | null {
    if (!document) return null;
    if (document.settingsVersion === 1 && profileId === defaultProfile) {
      return normalizeUserSettings({ presetId: document.presetId, delivery: document });
    }
    if (document.settingsVersion !== 2) return null;
    const profiles = document.profiles as Record<string, unknown>;
    if (!Object.hasOwn(profiles, profileId)) return null;
    const value = profiles[profileId];
    if (!value || typeof value !== "object" || !("delivery" in value) || !value.delivery || typeof value.delivery !== "object") throw new Error("用户投递设置格式无效");
    return normalizeUserSettings(value);
  }

  async function read(profileId = defaultProfile): Promise<UserSettings | null> {
    checkedProfile(profileId);
    await pending;
    return profileSettings(await readDocument(), profileId);
  }

  function save(value: unknown, onlyIfMissing = false, profileId = defaultProfile): Promise<UserSettings> {
    checkedProfile(profileId);
    const operation = pending.then(async () => {
      const document = await readDocument();
      const current = profileSettings(document, profileId);
      if (onlyIfMissing && current) return current;
      const settings = normalizeUserSettings(value);
      const profiles = document?.settingsVersion === 2 ? { ...document.profiles as Record<string, unknown> } : {};
      if (document?.settingsVersion === 1) profiles[defaultProfile] = profileSettings(document, defaultProfile);
      profiles[profileId] = settings;
      const defaultSettings = profiles[defaultProfile] ? normalizeUserSettings(profiles[defaultProfile]) : settings;
      const next = { ...document, ...defaultSettings.delivery, settingsVersion: 2, presetId: defaultSettings.presetId, profiles };
      await mkdir(path.dirname(file), { recursive: true });
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify(next, null, 2) + "\n", { flag: "wx", mode: 0o600 });
        await rename(temporary, file);
      } finally {
        await rm(temporary, { force: true });
      }
      return settings;
    });
    pending = operation.catch(() => undefined);
    return operation;
  }

  async function readLegacy() {
    await pending;
    const document = await readDocument();
    return document && document.settingsVersion === undefined ? normalizeFirstRunInput(document).delivery : null;
  }

  return { read, save, readLegacy };
}

function aiSettingsPath(root: string) {
  return path.join(root, ".guanzizai", "ai-settings.json");
}

export function normalizeAiSettings(value: unknown) {
  const input = value && typeof value === "object" ? value as { backend?: unknown; model?: unknown; apiBaseUrl?: unknown } : {};
  return {
    backend: input.backend === "api" || input.backend === "codex" || input.backend === "opencode" ? input.backend : "off",
    model: typeof input.model === "string" ? input.model.trim().slice(0, 160) : "",
    apiBaseUrl: typeof input.apiBaseUrl === "string" && /^https?:\/\/[^\s]+$/.test(input.apiBaseUrl.trim()) ? input.apiBaseUrl.trim().replace(/\/+$/, "") : "",
  };
}

export async function readAiSettings(root: string) {
  try {
    return normalizeAiSettings(JSON.parse(await readFile(aiSettingsPath(root), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    return normalizeAiSettings({});
  }
}

export async function writeAiSettings(root: string, settings: unknown) {
  const normalized = normalizeAiSettings(settings);
  const target = aiSettingsPath(root);
  await mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(normalized, null, 2), { flag: "wx", mode: 0o600 });
    await rename(temporary, target);
  } finally { await rm(temporary, { force: true }); }
  return normalized;
}


type PrintSettings = { printer: string };

function printSettingsPath(root: string) {
  return path.join(root, ".guanzizai", "print-settings.json");
}

export async function readPrintSettings(root: string): Promise<PrintSettings> {
  try {
    const value = JSON.parse(await readFile(printSettingsPath(root), "utf8")) as Partial<PrintSettings>;
    return { printer: typeof value.printer === "string" ? value.printer : "" };
  } catch {
    return { printer: "" };
  }
}

export async function writePrintSettings(root: string, printer: string) {
  await mkdir(path.dirname(printSettingsPath(root)), { recursive: true });
  await writeFile(printSettingsPath(root), JSON.stringify({ printer }, null, 2), "utf8");
}
