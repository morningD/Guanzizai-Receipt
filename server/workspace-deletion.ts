import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { createCredentialStore } from "./credential-store";
import { prepareDeviceAi } from "./workspace-ai-device";
import { stageLegacyWorkspace, rollbackLegacyWorkspace, cleanupLegacyStage } from "./workspace-legacy-trash";
import { freezeWorkspace, flushWorkspaceLogs, thawWorkspace } from "./workspace-lifecycle";
import { createWorkspaceRegistryStore } from "./workspace-registry";
import { createWorkspaceSharingStore, resolveSharedAiOwner } from "./workspace-sharing";
import { checkedWorkspaceDirectory, moveToSystemTrash, trashWorkspaceDirectory } from "./workspace-trash";

async function exists(file: string) {
  try { await lstat(file); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

async function recoveryRecord(directory: string, record: { profileId: string; credentialNamespace: string; alias?: string; legacy: boolean }) {
  const privateRoot = path.join(directory, ".guanzizai");
  try { await mkdir(privateRoot, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const info = await lstat(privateRoot);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("用户资料目录无效");
  const file = path.join(privateRoot, "workspace-recovery.json");
  try { await writeFile(file, JSON.stringify({ version: 1, ...record }, null, 2) + "\n", { flag: "wx", mode: 0o600 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("用户恢复记录无效");
    const prior = JSON.parse(await readFile(file, "utf8")) as { profileId?: string; credentialNamespace?: string };
    if (prior.profileId !== record.profileId || prior.credentialNamespace !== record.credentialNamespace) throw new Error("用户恢复记录冲突");
  }
}

/** 删除前阻断并发写入；系统回收站失败时保留或恢复用户数据。 */
export async function deleteWorkspace(baseRoot: string, profileId: string, options: { trash?: (target: string) => Promise<void>; credentials?: ReturnType<typeof createCredentialStore> } = {}) {
  const registry = createWorkspaceRegistryStore(baseRoot);
  const sharing = createWorkspaceSharingStore(baseRoot);
  const document = await registry.read();
  const entry = document?.profiles.find((item) => item.profileId === profileId);
  if (!document || !entry) throw new Error("用户不存在");
  const legacy = document.legacyOwnerId === profileId;
  const target = path.join(baseRoot, ".guanzizai", "workspaces", profileId);
  freezeWorkspace(baseRoot, profileId);
  const frozenPeers: string[] = [];
  let marked = entry.state === "deleting";
  let moved = false;
  let trashStarted = false;
  try {
    await flushWorkspaceLogs(baseRoot, profileId);
    if (!marked) { await registry.deletionTransition(profileId, "begin"); marked = true; }
    const policy = await sharing.read(document);
    if (policy.aiOwnerId === profileId || (legacy && policy.aiOwnerId === "legacy")) {
      // 旧共享模式的其他窗口可能仍在调用来源目录；复制期间先阻止其发起新工作。
      for (const peer of document.profiles.filter((item) => item.profileId !== profileId)) {
        freezeWorkspace(baseRoot, peer.profileId);
        frozenPeers.push(peer.profileId);
      }
      const source = await resolveSharedAiOwner(baseRoot, profileId);
      if (!source) throw new Error("共享 AI 来源不可用");
      const device = await prepareDeviceAi(baseRoot, source, options.credentials);
      await sharing.set(document, device.namespace, policy.aiOwnerId);
    }
    if (legacy && (!entry.state || await exists(target))) await stageLegacyWorkspace(baseRoot, profileId, entry.credentialNamespace);
    if (await exists(target)) {
      const checked = await checkedWorkspaceDirectory(baseRoot, profileId);
      await recoveryRecord(checked, { profileId, credentialNamespace: entry.credentialNamespace, alias: entry.alias, legacy });
      trashStarted = true;
      await trashWorkspaceDirectory(baseRoot, profileId, options.trash ?? moveToSystemTrash);
      moved = true;
    } else if (entry.state !== "deleting") throw new Error("用户目录不存在，未删除用户");
    else moved = true; // A previous attempt moved it, but could not finalize the registry.
    await registry.deletionTransition(profileId, "finish");
  } catch (error) {
    if (trashStarted && !await exists(target)) moved = true;
    if (marked && !moved) {
      if (legacy && await exists(path.join(target, ".legacy-trash-plan.json"))) {
        await rollbackLegacyWorkspace(baseRoot, profileId, entry.credentialNamespace);
        await cleanupLegacyStage(baseRoot, profileId);
      }
      await registry.deletionTransition(profileId, "cancel");
    }
    throw error;
  } finally { for (const peer of frozenPeers) thawWorkspace(baseRoot, peer); thawWorkspace(baseRoot, profileId); }
}
