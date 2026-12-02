import { lstat, mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import { createLocalMaterialsMiddleware } from "./local-materials";
import { resolveWorkspaceContext } from "./workspace-context";
import type { WorkspaceRegistryDocument } from "./workspace-registry";
import type { createCredentialStore } from "./credential-store";
import { resolveSharedAiOwner } from "./workspace-sharing";
import { registerWorkspaceRuntime } from "./workspace-lifecycle";

async function ensurePrivateDirectory(directory: string) {
  try { await mkdir(directory, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("工作空间目录无效或为符号链接");
}

/** 仅供隔离功能逐步接入；尚未完成的接口由实验性处理器拒绝。 */
export async function createRegisteredWorkspaceService(baseRoot: string, registry: WorkspaceRegistryDocument, profileId: string, credentials?: ReturnType<typeof createCredentialStore>, registerLifecycle = false) {
  const ids = registry.profiles.map((profile) => profile.profileId);
  const namespaces = registry.profiles.map((profile) => profile.credentialNamespace);
  if (new Set(ids).size !== ids.length || new Set(namespaces).size !== namespaces.length) throw new Error("工作空间注册表包含重复项");
  const context = resolveWorkspaceContext(baseRoot, { legacyOwnerId: registry.legacyOwnerId, profileIds: ids, retiredLegacyOwner: registry.retiredLegacyOwner }, profileId);
  const namespace = registry.profiles.find((profile) => profile.profileId === profileId)?.credentialNamespace;
  if (!namespace || !/^[a-f0-9]{32}$/.test(namespace)) throw new Error("工作空间凭据命名空间无效");
  const canonicalBase = await realpath(baseRoot);
  let dataRoot = canonicalBase;
  if (!context.isLegacy) {
    const privateRoot = path.join(canonicalBase, ".guanzizai");
    const spaces = path.join(privateRoot, "workspaces");
    await ensurePrivateDirectory(privateRoot);
    await ensurePrivateDirectory(spaces);
    dataRoot = path.join(spaces, profileId);
    await ensurePrivateDirectory(dataRoot);
    await ensurePrivateDirectory(path.join(dataRoot, "data"));
  }
  const resolveAiOwner = async () => {
    const owner = await resolveSharedAiOwner(canonicalBase, profileId);
    if (!owner) throw new Error("AI 配置所属用户不存在");
    return owner;
  };
  const middleware = createLocalMaterialsMiddleware({ experimentalWorkspaceRoot: dataRoot, experimentalWorkspaceProfileId: profileId, experimentalCredentialNamespace: namespace, experimentalCredentials: credentials, experimentalDeviceRoot: canonicalBase, resolveAiOwner });
  if (registerLifecycle) registerWorkspaceRuntime(baseRoot, profileId, { hasBackgroundWork: middleware.hasBackgroundWork, stopTimers: middleware.stopTimers, flushLogs: middleware.flushLogs });
  return { context: Object.freeze({ ...context, dataRoot }), middleware };
}
