import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createWorkspaceCatalog } from "./workspace-catalog";
import { createWorkspaceDispatcher } from "./workspace-dispatch";
import { API_KEYCHAIN_SERVICE, SCHOOL_SSO_KEYCHAIN_SERVICE, workspaceCredentialService } from "./credential-services";
import { migrateLegacyWorkspaceCredentials } from "./workspace-credential-migration";
import { createWorkspaceRegistryStore } from "./workspace-registry";

it("删除须确认，回收站放回后可恢复用户及旧地址", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "receipt-catalog-delete-"));
  const registry = createWorkspaceRegistryStore(root);
  await registry.update("user-owner", "user-other");
  await registry.assignAliases({ "user-owner": "Owner", "user-other": "Other" });
  const target = path.join(root, ".guanzizai/workspaces/user-other");
  await mkdir(path.join(target, ".guanzizai/user-profiles"), { recursive: true });
  await writeFile(path.join(target, ".guanzizai/user-profiles/profiles.json"), JSON.stringify([{ id: "user-other", profile: { chineseName: "虚构用户" } }]));
  const trash = path.join(root, "synthetic-trash");
  const events: Array<{ event: string; status: number }> = [];
  const catalog = createWorkspaceCatalog(root, undefined, undefined, (file) => rename(file, trash), (event, status) => events.push({ event, status }));
  const dispatch = createWorkspaceDispatcher(root);
  const server = createServer((req, res) => { if (req.url === "/api/workspaces") void catalog(req, res); else void dispatch(req, res, () => res.writeHead(404).end()); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); if (!address || typeof address === "string") throw new Error("test server unavailable");
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (body: unknown) => fetch(`${origin}/api/workspaces`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  try {
    expect((await post({ action: "delete-user", profileId: "user-other" })).status).toBe(400);
    expect((await post({ action: "delete-user", profileId: "user-other", confirmed: true })).status).toBe(200);
    expect((await fetch(`${origin}/workspace/user-other/api/receipt-lines`)).status).toBe(403);
    await rename(trash, target);
    const before = await (await fetch(`${origin}/api/workspaces`)).json();
    expect(before.recoverable).toEqual([{ id: "user-other", alias: "other", label: "虚构用户" }]);
    expect((await post({ action: "restore-user", profileId: "user-other" })).status).toBe(200);
    expect((await (await fetch(`${origin}/api/workspaces`)).json()).profiles.find((item: { id: string }) => item.id === "user-other").alias).toBe("other");
    expect(events).toEqual([{ event: "delete-user", status: 400 }, { event: "delete-user", status: 200 }, { event: "restore-user", status: 200 }]);
    expect(JSON.stringify(events)).not.toContain("user-other");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

it("用户目录须明确指定旧库归属，新增用户与原库独立", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "receipt-catalog-"));
  const profilesDir = path.join(root, ".guanzizai", "user-profiles");
  await Promise.all([mkdir(profilesDir, { recursive: true }), mkdir(path.join(root, "data"))]);
  const original = [{ id: "user-owner", profile: { chineseName: "旧用户", schoolSsoAccount: "private-account", avatar: "🙂" } }];
  await writeFile(path.join(profilesDir, "profiles.json"), JSON.stringify(original));
  await writeFile(path.join(root, "data", "receipt-lines.json"), JSON.stringify({ lines: [{ id: "original" }] }));
  const secrets = new Map([[API_KEYCHAIN_SERVICE, "synthetic-api"], [`${SCHOOL_SSO_KEYCHAIN_SERVICE}-user-owner`, "synthetic-sso"]]);
  const credentials = {
    has: async (service: string) => secrets.has(service),
    read: async (service: string) => { const value = secrets.get(service); if (!value) throw new Error("missing"); return value; },
    save: async (service: string, value: string) => { secrets.set(service, value); },
    saveIfMissing: async (service: string, value: string) => { if (secrets.has(service)) return false; secrets.set(service, value); return true; },
  };
  const cliSources = { codex: path.join(root, "old-codex-auth"), opencode: path.join(root, "old-opencode-auth") };
  await Promise.all([writeFile(cliSources.codex, "synthetic-codex-auth"), writeFile(cliSources.opencode, "synthetic-opencode-auth")]);
  const catalog = createWorkspaceCatalog(root, credentials, cliSources);
  const dispatch = createWorkspaceDispatcher(root, credentials);
  const server = createServer((request, response) => {
    if (request.url === "/api/workspaces") void catalog(request, response);
    else void dispatch(request, response, () => response.writeHead(404).end());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("test server unavailable");
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (body: unknown, headers: Record<string, string> = {}) => fetch(`${origin}/api/workspaces`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  try {
    const initial = await (await fetch(`${origin}/api/workspaces`)).json();
    expect(initial).toEqual({ initialized: false, legacyCandidates: [{ id: "user-owner", label: "旧用户", avatar: "🙂" }], sharing: { version: 1, aiOwnerId: null } });
    expect(JSON.stringify(initial)).not.toContain("private-account");
    await writeFile(path.join(root, ".guanzizai/ai-settings.json"), JSON.stringify({ backend: "api", model: "legacy-model" }));
    expect((await post({ action: "set-ai-sharing", profileId: "legacy", enabled: true })).status).toBe(200);
    expect((await post({ profileId: "user-owner" })).status).toBe(409);
    expect((await post({ profileId: "user-owner", confirmLegacyOwner: true }, { Origin: "http://evil.invalid" })).status).toBe(403);
    expect((await post({ profileId: "user-owner", confirmLegacyOwner: true })).status).toBe(200);
    expect((await post({ profileId: "user-other", confirmLegacyOwner: true })).status).toBe(200);
    expect((await (await fetch(`${origin}/workspace/user-other/api/ai-settings`)).json()).settings.model).toBe("legacy-model");
    expect((await post({ action: "set-ai-sharing", profileId: "legacy", enabled: false })).status).toBe(200);
    const catalogResult = await (await fetch(`${origin}/api/workspaces`)).json();
    expect(catalogResult.legacyOwnerId).toBe("user-owner");
    expect(catalogResult.profiles.map((item: { id: string }) => item.id)).toEqual(["user-owner", "user-other"]);
    expect(JSON.stringify(catalogResult)).not.toContain("credentialNamespace");
    expect((await post({ action: "migrate-legacy-credentials", profileId: "user-other" })).status).toBe(403);
    const migration = await post({ action: "migrate-legacy-credentials", profileId: "user-owner" });
    expect(await migration.json()).toEqual({ migrated: { apiKey: "copied", schoolSso: "copied" } });
    const registry = JSON.parse(await readFile(path.join(root, ".guanzizai", "workspaces.json"), "utf8"));
    const namespace = registry.profiles.find((item: { profileId: string }) => item.profileId === "user-owner").credentialNamespace;
    const newApi = workspaceCredentialService(API_KEYCHAIN_SERVICE, namespace);
    const newSchool = `${workspaceCredentialService(SCHOOL_SSO_KEYCHAIN_SERVICE, namespace)}-user-owner`;
    expect(secrets.get(newApi)).toBe("synthetic-api");
    expect(secrets.get(newSchool)).toBe("synthetic-sso");
    secrets.set(newApi, "new-key");
    const repeated = await post({ action: "migrate-legacy-credentials", profileId: "user-owner" });
    expect(await repeated.json()).toEqual({ migrated: { apiKey: "preserved", schoolSso: "preserved" } });
    expect(secrets.get(newApi)).toBe("new-key");
    expect(secrets.get(API_KEYCHAIN_SERVICE)).toBe("synthetic-api");
    expect((await post({ action: "migrate-legacy-cli", profileId: "user-other" })).status).toBe(403);
    expect(await (await post({ action: "migrate-legacy-cli", profileId: "user-owner" })).json()).toEqual({ migrated: { codex: "copied", opencode: "copied" } });
    expect(await (await post({ action: "migrate-legacy-cli", profileId: "user-owner" })).json()).toEqual({ migrated: { codex: "preserved", opencode: "preserved" } });
    expect(JSON.parse(await readFile(path.join(root, "data", "receipt-lines.json"), "utf8")).lines[0].id).toBe("original");
    const owner = await (await fetch(`${origin}/workspace/user-owner/api/receipt-lines`)).json();
    const other = await (await fetch(`${origin}/workspace/user-other/api/receipt-lines`)).json();
    expect(owner.lines[0].id).toBe("original");
    expect(other.lines ?? []).toHaveLength(0);
    const scopedPost = (profile: string, endpoint: string, body: unknown) => fetch(`${origin}/workspace/${profile}/api/${endpoint}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    await scopedPost("user-owner", "ai-settings", { backend: "api", model: "shared-model" });
    await scopedPost("user-other", "ai-settings", { backend: "codex", model: "private-model" });
    const shared = await post({ action: "set-ai-sharing", profileId: "user-owner", enabled: true });
    expect(shared.status).toBe(200);
    const deviceId = (await shared.json()).sharing.aiOwnerId as string;
    expect(deviceId).toMatch(/^device-[a-f0-9]{32}$/);
    const getAi = async (profile: string) => (await (await fetch(`${origin}/workspace/${profile}/api/ai-settings`)).json()).settings;
    expect((await getAi("user-other")).model).toBe("shared-model");
    await scopedPost("user-other", "ai-settings", { backend: "api", model: "updated-shared-model" });
    expect((await getAi("user-owner")).model).toBe("updated-shared-model");
    expect((await scopedPost("user-other", "ai-api-key", { apiKey: "updated-shared-key" })).status).toBe(200);
    expect(secrets.get(workspaceCredentialService(API_KEYCHAIN_SERVICE, deviceId))).toBe("updated-shared-key");
    expect(secrets.get(newApi)).toBe("new-key");
    let authorization = "";
    const ai = createServer((request, response) => {
      authorization = request.headers.authorization ?? "";
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
    });
    await new Promise<void>((resolve) => ai.listen(0, "127.0.0.1", resolve));
    try {
      const address = ai.address();
      if (!address || typeof address === "string") throw new Error("test AI unavailable");
      await scopedPost("user-owner", "ai-settings", { backend: "api", model: "updated-shared-model", apiBaseUrl: `http://127.0.0.1:${address.port}/v1` });
      const models = await fetch(`${origin}/workspace/user-other/api/ai-models?backend=api`);
      expect(models.status).toBe(200);
      expect(authorization).toBe("Bearer updated-shared-key");
    } finally { await new Promise<void>((resolve, reject) => ai.close((error) => error ? reject(error) : resolve())); }
    expect((await post({ action: "register", profileId: "user-third" })).status).toBe(200);
    expect((await getAi("user-third")).model).toBe("updated-shared-model");
    expect((await post({ action: "set-ai-sharing", profileId: "user-other", enabled: false })).status).toBe(200);
    expect((await getAi("user-other")).model).toBe("private-model");
    expect(secrets.get(newSchool)).toBe("synthetic-sso");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

it("迁移途中目标已由用户设置时保留新值；来源不可读取时不伪造成功", async () => {
  const namespace = "a".repeat(32);
  const registry = { version: 1 as const, legacyOwnerId: "user-owner", profiles: [{ profileId: "user-owner", credentialNamespace: namespace }] };
  const target = workspaceCredentialService(API_KEYCHAIN_SERVICE, namespace);
  const secrets = new Map([[API_KEYCHAIN_SERVICE, "old-value"]]);
  const credentials = {
    has: async (service: string) => secrets.has(service),
    read: async (service: string) => { const value = secrets.get(service); if (!value) throw new Error("missing"); return value; },
    save: async (service: string, value: string) => { secrets.set(service, value); },
    saveIfMissing: async (service: string, value: string) => { secrets.set(service, "concurrent-new-value"); if (secrets.has(service)) return false; secrets.set(service, value); return true; },
  };
  const result = await migrateLegacyWorkspaceCredentials(credentials, registry, "user-owner");
  expect(result).toEqual({ apiKey: "preserved", schoolSso: "unavailable" });
  expect(secrets.get(target)).toBe("concurrent-new-value");
  expect(secrets.get(API_KEYCHAIN_SERVICE)).toBe("old-value");
  const unreadable = { ...credentials, has: async (service: string) => service === API_KEYCHAIN_SERVICE, read: async () => { throw new Error("locked"); } };
  await expect(migrateLegacyWorkspaceCredentials(unreadable, registry, "user-owner")).rejects.toThrow("locked");
});
