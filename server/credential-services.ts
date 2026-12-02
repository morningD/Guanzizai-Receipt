export const API_KEYCHAIN_SERVICE = "guanzizai-receipt-openai-api-key";
export const SCHOOL_SSO_KEYCHAIN_SERVICE = "guanzizai-receipt-school-sso-password";

export function workspaceCredentialService(service: string, namespace: string) {
  if (!/^[a-z0-9-]{1,100}$/.test(namespace)) throw new Error("凭据命名空间无效");
  return `${service}-workspace-${namespace}`;
}
