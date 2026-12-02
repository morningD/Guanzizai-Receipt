import type { LineDelivery } from "./types";
import { emptyDelivery, normalizeFirstRunInput } from "./first-run";

export type CollegePreset = { id: string; label: string; organization: string; delivery: LineDelivery };

export const collegePresets: CollegePreset[] = [
  { id: "general", label: "通用配置", organization: "", delivery: { ...emptyDelivery } },
  { id: "ecnu-dase", label: "华师大数据科学与工程学院", organization: "数据科学与工程学院", delivery: { campus: "普陀校区", approver: "20199620/吴仪", printByFinance: true } },
];

export function recommendCollegePreset(organization: string, verified: boolean): CollegePreset | undefined {
  if (!verified) return undefined;
  const name = organization.trim().replace(/^华东师范大学[ ··]*/, "");
  return collegePresets.find((preset) => preset.organization && name === preset.organization);
}

export type UserSettings = { version: 1; presetId: string; delivery: LineDelivery; presetMode?: "automatic" | "manual" };

export function applyAutomaticCollegePreset(settings: UserSettings, organization: string, verified: boolean): UserSettings {
  const preset = recommendCollegePreset(organization, verified);
  if (!preset || settings.presetMode === "manual") return settings;
  const empty = !settings.delivery.campus && !settings.delivery.approver && !settings.delivery.printByFinance;
  if (settings.presetMode !== "automatic" && !empty) return settings;
  if (settings.presetId === preset.id && settings.presetMode === "automatic") return settings;
  return { ...settings, presetId: preset.id, presetMode: "automatic", delivery: { ...preset.delivery } };
}

export function normalizeUserSettings(value: unknown): UserSettings {
  const input = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const presetId = typeof input.presetId === "string" && collegePresets.some((preset) => preset.id === input.presetId) ? input.presetId : "general";
  const presetMode = input.presetMode === "automatic" || input.presetMode === "manual" ? input.presetMode : undefined;
  return { version: 1, presetId, delivery: normalizeFirstRunInput(input.delivery).delivery, ...(presetMode ? { presetMode } : {}) };
}

export function resolveDelivery(line: LineDelivery | undefined, settings: UserSettings | null, legacy: LineDelivery | undefined): LineDelivery {
  return line ?? settings?.delivery ?? legacy ?? emptyDelivery;
}
