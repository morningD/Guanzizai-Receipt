import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { validProfileId } from "./workspace-context";
import { uniqueWorkspaceAlias, validWorkspaceAlias } from "./workspace-alias";

export type WorkspaceRegistryDocument = {
  version: 1;
  legacyOwnerId: string;
  retiredLegacyOwner?: boolean;
  reservedAliases?: string[];
  profiles: Array<{ profileId: string; credentialNamespace: string; alias?: string; state?: "deleting" }>;
};

function validate(value: unknown): WorkspaceRegistryDocument {
  if (!value || typeof value !== "object") throw new Error("工作空间注册表格式无效");
  const doc = value as Partial<WorkspaceRegistryDocument>;
  if (doc.version !== 1 || typeof doc.legacyOwnerId !== "string" || !validProfileId(doc.legacyOwnerId) || !Array.isArray(doc.profiles)) throw new Error("工作空间注册表格式无效");
  const ids = new Set<string>();
  const namespaces = new Set<string>();
  const aliases = new Set<string>();
  if (doc.reservedAliases !== undefined) {
    if (!Array.isArray(doc.reservedAliases)) throw new Error("保留的用户地址无效");
    for (const alias of doc.reservedAliases) {
      if (typeof alias !== "string" || !validWorkspaceAlias(alias) || aliases.has(alias)) throw new Error("保留的用户地址无效");
      aliases.add(alias);
    }
  }
  for (const entry of doc.profiles) {
    if (!entry || typeof entry.profileId !== "string" || !validProfileId(entry.profileId) || typeof entry.credentialNamespace !== "string" || !/^[a-f0-9]{32}$/.test(entry.credentialNamespace) || ids.has(entry.profileId) || namespaces.has(entry.credentialNamespace)) throw new Error("工作空间注册表格式无效");
    ids.add(entry.profileId);
    namespaces.add(entry.credentialNamespace);
    if (entry.alias !== undefined) {
      if (typeof entry.alias !== "string" || !validWorkspaceAlias(entry.alias) || aliases.has(entry.alias)) throw new Error("用户地址别名无效或重复");
      aliases.add(entry.alias);
    }
    if (entry.state !== undefined && entry.state !== "deleting") throw new Error("用户状态无效");
  }
  if (doc.retiredLegacyOwner !== undefined && doc.retiredLegacyOwner !== true) throw new Error("旧库状态无效");
  if (doc.retiredLegacyOwner ? ids.has(doc.legacyOwnerId) : !ids.has(doc.legacyOwnerId)) throw new Error("旧库归属用户状态无效");
  return doc as WorkspaceRegistryDocument;
}

/** 目录必须已存在；仅由可信调用方选择旧库用户，禁止自动猜测归属。 */
export function createWorkspaceRegistryStore(baseRoot: string) {
  if (!path.isAbsolute(baseRoot)) throw new Error("数据目录必须是绝对路径");
  async function directory(create: boolean) {
    const root = await realpath(baseRoot);
    const dir = path.join(root, ".guanzizai");
    if (create) await mkdir(dir, { recursive: true });
    const stat = await lstat(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("工作空间注册表目录无效");
    return dir;
  }
  async function readAt(dir: string): Promise<WorkspaceRegistryDocument | null> {
    const file = path.join(dir, "workspaces.json");
    try {
      const stat = await lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("工作空间注册表文件无效");
      return validate(JSON.parse(await readFile(file, "utf8")) as unknown);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  async function read() {
    try { return await readAt(await directory(false)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  }
  async function update(legacyOwnerId: string, profileId: string) {
    if (!validProfileId(legacyOwnerId) || !validProfileId(profileId)) throw new Error("用户标识无效");
    const dir = await directory(true);
    const lockPath = path.join(dir, "workspaces.lock");
    // Exclusive creation protects concurrent writers across processes; a stale lock is never silently removed.
    const lock = await open(lockPath, "wx", 0o600);
    try {
      const existing = await readAt(dir);
      if (existing && existing.legacyOwnerId !== legacyOwnerId) throw new Error("旧库归属已确定，不能自动更改");
      const doc: WorkspaceRegistryDocument = existing ?? { version: 1, legacyOwnerId, profiles: [{ profileId: legacyOwnerId, credentialNamespace: randomUUID().replaceAll("-", "") }] };
      if (doc.retiredLegacyOwner && profileId === doc.legacyOwnerId) throw new Error("已移除的用户标识不能重复使用");
      if (!doc.profiles.some((entry) => entry.profileId === profileId)) doc.profiles.push({ profileId, credentialNamespace: randomUUID().replaceAll("-", "") });
      const temporary = path.join(dir, `workspaces.${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, JSON.stringify(validate(doc), null, 2) + "\n", { flag: "wx", mode: 0o600 });
        await rename(temporary, path.join(dir, "workspaces.json"));
      } finally { await rm(temporary, { force: true }); }
      return doc;
    } finally { await lock.close(); await rm(lockPath, { force: true }); }
  }
  async function assignAliases(names: Readonly<Record<string, string>>) {
    const dir = await directory(false);
    const lockPath = path.join(dir, "workspaces.lock");
    const lock = await open(lockPath, "wx", 0o600);
    try {
      const doc = await readAt(dir);
      if (!doc) throw new Error("工作空间尚未初始化");
      const used = new Set([...(doc.reservedAliases ?? []), ...doc.profiles.flatMap((entry) => entry.alias ? [entry.alias] : [])]);
      let changed = false;
      for (const entry of doc.profiles) {
        if (entry.alias) continue;
        const name = names[entry.profileId]?.trim();
        if (!name) continue;
        entry.alias = uniqueWorkspaceAlias(name, used);
        used.add(entry.alias);
        changed = true;
      }
      if (changed) {
        const temporary = path.join(dir, `workspaces.${randomUUID()}.tmp`);
        try {
          await writeFile(temporary, JSON.stringify(validate(doc), null, 2) + "\n", { flag: "wx", mode: 0o600 });
          await rename(temporary, path.join(dir, "workspaces.json"));
        } finally { await rm(temporary, { force: true }); }
      }
      return doc;
    } finally { await lock.close(); await rm(lockPath, { force: true }); }
  }
  async function deletionTransition(profileId: string, action: "begin" | "cancel" | "finish") {
    if (!validProfileId(profileId)) throw new Error("用户标识无效");
    const dir = await directory(false);
    const lockPath = path.join(dir, "workspaces.lock");
    const lock = await open(lockPath, "wx", 0o600);
    try {
      const doc = await readAt(dir);
      const entry = doc?.profiles.find((item) => item.profileId === profileId);
      if (!doc || !entry) throw new Error("用户不存在");
      if (action === "begin") {
        if (entry.state === "deleting") throw new Error("用户正在删除");
        entry.state = "deleting";
      } else if (action === "cancel") {
        if (entry.state !== "deleting") throw new Error("用户未处于删除状态");
        delete entry.state;
      } else {
        if (entry.state !== "deleting") throw new Error("用户未处于删除状态");
        if (entry.alias) doc.reservedAliases = [...(doc.reservedAliases ?? []), entry.alias];
        doc.profiles = doc.profiles.filter((item) => item.profileId !== profileId);
        if (profileId === doc.legacyOwnerId) doc.retiredLegacyOwner = true;
      }
      const temporary = path.join(dir, `workspaces.${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, JSON.stringify(validate(doc), null, 2) + "\n", { flag: "wx", mode: 0o600 });
        await rename(temporary, path.join(dir, "workspaces.json"));
      } finally { await rm(temporary, { force: true }); }
      return doc;
    } finally { await lock.close(); await rm(lockPath, { force: true }); }
  }
  async function restore(entry: { profileId: string; credentialNamespace: string; alias?: string }, legacy: boolean) {
    if (!validProfileId(entry.profileId) || !/^[a-f0-9]{32}$/.test(entry.credentialNamespace) || (entry.alias !== undefined && !validWorkspaceAlias(entry.alias))) throw new Error("用户恢复记录无效");
    const dir = await directory(false);
    const lockPath = path.join(dir, "workspaces.lock");
    const lock = await open(lockPath, "wx", 0o600);
    try {
      const doc = await readAt(dir);
      if (!doc || doc.profiles.some((item) => item.profileId === entry.profileId || item.credentialNamespace === entry.credentialNamespace || (entry.alias && item.alias === entry.alias))) throw new Error("用户恢复记录与现有用户冲突");
      if (legacy) {
        if (!doc.retiredLegacyOwner || doc.legacyOwnerId !== entry.profileId) throw new Error("原票据库的恢复记录不匹配");
        delete doc.retiredLegacyOwner;
      } else if (doc.legacyOwnerId === entry.profileId) throw new Error("原票据库的恢复记录不匹配");
      if (entry.alias) doc.reservedAliases = (doc.reservedAliases ?? []).filter((alias) => alias !== entry.alias);
      doc.profiles.push({ ...entry });
      const temporary = path.join(dir, `workspaces.${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, JSON.stringify(validate(doc), null, 2) + "\n", { flag: "wx", mode: 0o600 });
        await rename(temporary, path.join(dir, "workspaces.json"));
      } finally { await rm(temporary, { force: true }); }
      return doc;
    } finally { await lock.close(); await rm(lockPath, { force: true }); }
  }
  return { read, update, assignAliases, deletionTransition, restore };
}
