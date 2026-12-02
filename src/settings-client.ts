import { normalizeUserSettings, type UserSettings } from "./settings";
import type { LineDelivery } from "./types";
import { workspaceStorageKey } from "./workspace-client";

const legacyKey = "guanzizai:last-delivery:v2";
const migratedKey = "guanzizai:last-delivery:migrated:v1";

export function readLegacyDelivery(fallback?: LineDelivery): LineDelivery | undefined {
  try {
    if (localStorage.getItem(workspaceStorageKey(migratedKey)) === "1") return undefined;
    const raw = localStorage.getItem(workspaceStorageKey(legacyKey));
    if (raw) {
      const value: unknown = JSON.parse(raw);
      if (value && typeof value === "object" && ("campus" in value || "approver" in value || "printByFinance" in value)) {
        return normalizeUserSettings({ delivery: value }).delivery;
      }
    }
  } catch { /* 使用首次配置 */ }
  return fallback;
}

function markLegacyMigrated() {
  try { localStorage.setItem(workspaceStorageKey(migratedKey), "1"); } catch { /* 服务端设置已保存 */ }
}

export async function loadSettings(profileId = "profile-default", fallback?: LineDelivery): Promise<UserSettings | null> {
  const response = await fetch(`/api/settings?profileId=${encodeURIComponent(profileId)}`);
  if (!response.ok) throw new Error("无法读取设置");
  const body = await response.json() as { settings: UserSettings | null; firstRunDelivery?: LineDelivery | null };
  if (body.settings) {
    markLegacyMigrated();
    return normalizeUserSettings(body.settings);
  }
  const delivery = readLegacyDelivery(fallback ?? body.firstRunDelivery ?? undefined);
  if (!delivery) return null;
  const settings = await saveSettings({ version: 1, presetId: "general", delivery }, profileId, true);
  markLegacyMigrated();
  return settings;
}

export async function saveSettings(settings: UserSettings, profileId = "profile-default", onlyIfMissing = false): Promise<UserSettings> {
  const response = await fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ settings, profileId, onlyIfMissing }) });
  if (!response.ok) throw new Error("无法保存设置");
  const body = await response.json() as { settings: UserSettings };
  return normalizeUserSettings(body.settings);
}
