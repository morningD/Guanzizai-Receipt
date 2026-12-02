import path from "node:path";

/** 工作空间定位规则；调用者必须从可信的注册表提供已有用户和旧库归属。 */
export type WorkspaceRegistry = {
  legacyOwnerId: string;
  profileIds: readonly string[];
  retiredLegacyOwner?: boolean;
};

export type WorkspaceContext = Readonly<{
  profileId: string;
  dataRoot: string;
  isLegacy: boolean;
}>;

export const validProfileId = (id: string) => id === "profile-default" || /^user-[a-z0-9-]{1,100}$/.test(id);

/** 此函数仅计算路径，不创建、迁移或读取数据，也不构成访问权限校验。 */
export function resolveWorkspaceContext(baseRoot: string, registry: WorkspaceRegistry, profileId: string): WorkspaceContext {
  if (!path.isAbsolute(baseRoot)) throw new Error("数据目录必须是绝对路径");
  if (!validProfileId(registry.legacyOwnerId) || (!registry.retiredLegacyOwner && !registry.profileIds.includes(registry.legacyOwnerId))) throw new Error("旧库归属用户无效");
  if (!validProfileId(profileId) || !registry.profileIds.includes(profileId)) throw new Error("用户不存在或标识无效");
  const root = path.resolve(baseRoot);
  const isLegacy = profileId === registry.legacyOwnerId;
  return Object.freeze({ profileId, dataRoot: isLegacy ? root : path.join(root, ".guanzizai", "workspaces", profileId), isLegacy });
}
