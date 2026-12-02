import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { WorkspaceRegistryDocument } from "./workspace-registry";
import { createWorkspaceRegistryStore } from "./workspace-registry";

export type SharedWorkspaceSettings = { version: 1; aiOwnerId: string | null };
const empty: SharedWorkspaceSettings = { version: 1, aiOwnerId: null };
const writes = new Map<string, Promise<unknown>>();

function validate(value: unknown, registry: WorkspaceRegistryDocument | null): SharedWorkspaceSettings {
  if (!value || typeof value !== "object") throw new Error("共享配置格式无效");
  const data = value as Partial<SharedWorkspaceSettings>;
  const known = new Set(["legacy", ...(registry?.profiles.map((item) => item.profileId) ?? [])]);
  if (data.version !== 1 || (data.aiOwnerId !== null && (typeof data.aiOwnerId !== "string" || (!known.has(data.aiOwnerId) && !/^device-[a-f0-9]{32}$/.test(data.aiOwnerId))))) throw new Error("共享配置引用了无效的用户");
  return { version: 1, aiOwnerId: data.aiOwnerId };
}

/** 持久化共享来源；只记录用户标识，凭据仍保存在系统加密存储。 */
export function createWorkspaceSharingStore(root: string) {
  if (!path.isAbsolute(root)) throw new Error("数据目录无效");
  const directory = path.join(root, ".guanzizai");
  const file = path.join(directory, "workspace-sharing.json");
  async function read(registry: WorkspaceRegistryDocument | null): Promise<SharedWorkspaceSettings> {
    try {
      const stat = await lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("共享配置文件无效");
      return validate(JSON.parse(await readFile(file, "utf8")), registry);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...empty };
      throw error;
    }
  }
  function set(registry: WorkspaceRegistryDocument | null, owner: string | null, expected?: string | null) {
    const previous = writes.get(file) ?? Promise.resolve();
    const operation = previous.catch(() => undefined).then(async () => {
      await mkdir(directory, { recursive: true });
      const stat = await lstat(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("共享配置目录无效");
      const lockPath = path.join(directory, "workspace-sharing.lock");
      const lock = await open(lockPath, "wx", 0o600);
      try {
        const current = await read(registry);
        if (expected !== undefined && current.aiOwnerId !== expected) throw new Error("共享 AI 配置已变化，请重试");
        const next = validate({ ...current, aiOwnerId: owner }, registry);
        const temporary = `${file}.${randomUUID()}.tmp`;
        try {
          await writeFile(temporary, JSON.stringify(next, null, 2) + "\n", { flag: "wx", mode: 0o600 });
          await rename(temporary, file);
        } finally { await rm(temporary, { force: true }); }
        return next;
      } finally { await lock.close(); await rm(lockPath, { force: true }); }
    });
    writes.set(file, operation);
    void operation.finally(() => { if (writes.get(file) === operation) writes.delete(file); }).catch(() => undefined);
    return operation;
  }
  return { read, set };
}

/** 未共享时返回各自配置；旧界面使用 namespace 为空的原始设备配置。 */
export async function resolveSharedAiOwner(baseRoot: string, fallbackProfileId?: string) {
  const root = await realpath(baseRoot);
  const registry = await createWorkspaceRegistryStore(root).read();
  const sharing = await createWorkspaceSharingStore(root).read(registry);
  const ownerId = sharing.aiOwnerId ?? fallbackProfileId;
  if (!ownerId || ownerId === "legacy") return ownerId ? { root, namespace: "" } : undefined;
  if (/^device-[a-f0-9]{32}$/.test(ownerId)) {
    const deviceRoot = path.join(root, ".guanzizai", "device-ai", ownerId);
    for (const item of [path.join(root, ".guanzizai"), path.join(root, ".guanzizai", "device-ai"), deviceRoot]) {
      const stat = await lstat(item);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("共享 AI 配置目录无效");
    }
    return { root: deviceRoot, namespace: ownerId };
  }
  const owner = registry?.profiles.find((profile) => profile.profileId === ownerId);
  if (!owner || !registry) throw new Error("AI 配置所属用户不存在");
  let ownerRoot = root;
  if (ownerId !== registry.legacyOwnerId) {
    for (const item of [path.join(root, ".guanzizai"), path.join(root, ".guanzizai", "workspaces"), path.join(root, ".guanzizai", "workspaces", ownerId)]) {
      const stat = await lstat(item);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("AI 配置目录无效");
    }
    ownerRoot = path.join(root, ".guanzizai", "workspaces", ownerId);
  }
  return { root: ownerRoot, namespace: owner.credentialNamespace };
}
