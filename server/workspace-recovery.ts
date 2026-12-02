import { lstat, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { validWorkspaceAlias } from "./workspace-alias";
import { validProfileId } from "./workspace-context";
import { cleanupLegacyStage, rollbackLegacyWorkspace } from "./workspace-legacy-trash";
import { freezeWorkspace, thawWorkspace } from "./workspace-lifecycle";
import { createWorkspaceRegistryStore } from "./workspace-registry";
import { checkedWorkspaceDirectory } from "./workspace-trash";

export type WorkspaceRecoveryRecord = { profileId: string; credentialNamespace: string; alias?: string; legacy: boolean };

async function readRecovery(baseRoot: string, profileId: string): Promise<WorkspaceRecoveryRecord> {
  const directory = await checkedWorkspaceDirectory(baseRoot, profileId);
  const privateRoot = path.join(directory, ".guanzizai");
  const rootStat = await lstat(privateRoot);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error("恢复目录无效");
  const file = path.join(privateRoot, "workspace-recovery.json");
  const stat = await lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16_384) throw new Error("恢复记录无效");
  const value = JSON.parse(await readFile(file, "utf8")) as Partial<WorkspaceRecoveryRecord> & { version?: number };
  if (value.version !== 1 || value.profileId !== profileId || typeof value.credentialNamespace !== "string" || !/^[a-f0-9]{32}$/.test(value.credentialNamespace) || typeof value.legacy !== "boolean" || (value.alias !== undefined && (typeof value.alias !== "string" || !validWorkspaceAlias(value.alias)))) throw new Error("恢复记录无效");
  return { profileId, credentialNamespace: value.credentialNamespace, legacy: value.legacy, ...(value.alias ? { alias: value.alias } : {}) };
}

/** 用户在系统回收站中选择“放回原处”后，识别可恢复的用户目录。 */
export async function findRecoverableWorkspaces(baseRoot: string) {
  const registry = await createWorkspaceRegistryStore(baseRoot).read();
  if (!registry) return [];
  let names: string[];
  try { names = await readdir(path.join(baseRoot, ".guanzizai", "workspaces")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const registered = new Set(registry.profiles.map((item) => item.profileId));
  const result: Array<{ id: string; alias?: string; label: string }> = [];
  for (const name of names) {
    if (!validProfileId(name) || registered.has(name)) continue;
    try {
      const record = await readRecovery(baseRoot, name);
      if (record.legacy !== (registry.retiredLegacyOwner === true && registry.legacyOwnerId === name)) continue;
      const profilesPath = path.join(baseRoot, ".guanzizai", "workspaces", name, ".guanzizai", "user-profiles", "profiles.json");
      let profiles: Array<{ id?: string; profile?: { chineseName?: string; englishName?: string } }> = [];
      try {
        const stat = await lstat(profilesPath);
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("用户资料无效");
        profiles = JSON.parse(await readFile(profilesPath, "utf8"));
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      const profile = Array.isArray(profiles) ? profiles.find((item) => item?.id === name)?.profile : undefined;
      result.push({ id: name, alias: record.alias, label: (profile?.chineseName || profile?.englishName || "用户").slice(0, 80) });
    } catch { /* 忽略非本应用或无效的目录。 */ }
  }
  return result;
}

export async function restoreWorkspace(baseRoot: string, profileId: string) {
  const record = await readRecovery(baseRoot, profileId);
  const registry = createWorkspaceRegistryStore(baseRoot);
  const current = await registry.read();
  if (!current || current.profiles.some((entry) => entry.profileId === profileId)) throw new Error("用户已存在或用户目录无效");
  if (record.legacy !== (current.retiredLegacyOwner === true && current.legacyOwnerId === profileId)) throw new Error("恢复记录与用户目录不匹配");
  freezeWorkspace(baseRoot, profileId);
  try {
    if (record.legacy) await rollbackLegacyWorkspace(baseRoot, profileId, record.credentialNamespace);
    await registry.restore({ profileId, credentialNamespace: record.credentialNamespace, alias: record.alias }, record.legacy);
    if (record.legacy) {
      try { await cleanupLegacyStage(baseRoot, profileId); }
      catch { return { cleanupPending: true }; }
    }
    return { cleanupPending: false };
  } finally { thawWorkspace(baseRoot, profileId); }
}
