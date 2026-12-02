import type { createCredentialStore } from "./credential-store";
import { API_KEYCHAIN_SERVICE, SCHOOL_SSO_KEYCHAIN_SERVICE, workspaceCredentialService } from "./credential-services";
import type { WorkspaceRegistryDocument } from "./workspace-registry";

/** 仅复制原库归属用户自己的凭据；源凭据和目标中已有的凭据均保留。 */
export async function migrateLegacyWorkspaceCredentials(store: ReturnType<typeof createCredentialStore>, registry: WorkspaceRegistryDocument, profileId: string) {
  if (profileId !== registry.legacyOwnerId) throw new Error("只有旧库归属用户可以迁移原有凭据");
  const namespace = registry.profiles.find((item) => item.profileId === profileId)?.credentialNamespace;
  if (!namespace || !/^[a-f0-9]{32}$/.test(namespace)) throw new Error("工作空间凭据命名空间无效");
  const migrate = async (source: string, destination: string) => {
    if (await store.has(destination)) return "preserved" as const;
    if (!await store.has(source)) return "unavailable" as const;
    const value = await store.read(source);
    return await store.saveIfMissing(destination, value) ? "copied" as const : "preserved" as const;
  };
  return {
    apiKey: await migrate(API_KEYCHAIN_SERVICE, workspaceCredentialService(API_KEYCHAIN_SERVICE, namespace)),
    schoolSso: await migrate(`${SCHOOL_SSO_KEYCHAIN_SERVICE}-${profileId}`, `${workspaceCredentialService(SCHOOL_SSO_KEYCHAIN_SERVICE, namespace)}-${profileId}`),
  };
}
