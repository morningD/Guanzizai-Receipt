import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";
import { validProfileId } from "./workspace-context";
import { createWorkspaceRegistryStore } from "./workspace-registry";
import { createRegisteredWorkspaceService } from "./workspace-service";
import { createCredentialStore } from "./credential-store";
import { schoolCodeRoot } from "./school-runtime";
import { migrateLegacyWorkspaceCredentials } from "./workspace-credential-migration";
import { migrateWorkspaceCliAuth, prepareWorkspaceCli } from "./workspace-cli";
import { createWorkspaceSharingStore } from "./workspace-sharing";
import { resolveSharedAiOwner } from "./workspace-sharing";
import { prepareDeviceAi } from "./workspace-ai-device";
import { deleteWorkspace } from "./workspace-deletion";
import { findRecoverableWorkspaces, restoreWorkspace } from "./workspace-recovery";
import { workspaceBusinessEvents } from "../src/business-log";

type ProfileLabel = { id: string; label: string; avatar: string; aliasName: string };

async function readLabels(root: string): Promise<ProfileLabel[]> {
  let raw: string;
  try { raw = await readFile(path.join(root, ".guanzizai", "user-profiles", "profiles.json"), "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const records: unknown = JSON.parse(raw);
  if (!Array.isArray(records)) throw new Error("用户资料格式无效");
  return records.flatMap((item): ProfileLabel[] => {
    if (!item || typeof item !== "object" || typeof item.id !== "string" || !validProfileId(item.id)) return [];
    const profile = item.profile && typeof item.profile === "object" ? item.profile : {};
    const name = typeof profile.chineseName === "string" ? profile.chineseName.trim() : "";
    const english = typeof profile.englishName === "string" ? profile.englishName.trim() : "";
    return [{ id: item.id, label: (name || english || "未命名用户").slice(0, 80), avatar: typeof profile.avatar === "string" ? profile.avatar.slice(0, 32) : "🙂", aliasName: (english || name).slice(0, 120) }];
  });
}

/** 管理目录，不提供用户鉴权；首次指定旧库归属必须由调用方明确确认。 */
export function createWorkspaceCatalog(baseRoot: string, credentialOverride?: ReturnType<typeof createCredentialStore>, cliSources: { codex: string; opencode: string; opencodeDatabase?: string; opencodeConfig?: string } = { codex: path.join(homedir(), ".codex", "auth.json"), opencode: path.join(homedir(), ".local", "share", "opencode", "auth.json"), opencodeDatabase: path.join(homedir(), ".local", "share", "opencode", "opencode.db"), opencodeConfig: path.join(homedir(), ".config", "opencode") }, trashOverride?: (target: string) => Promise<void>, onEvent?: (event: string, status: number) => void) {
  const credentials = credentialOverride ?? createCredentialStore(baseRoot, schoolCodeRoot);
  const registry = createWorkspaceRegistryStore(baseRoot);
  const sharing = createWorkspaceSharingStore(baseRoot);
  const labelsFor = async (document: NonNullable<Awaited<ReturnType<typeof registry.read>>>) => Promise.all(document.profiles.map(async (entry) => {
    const root = entry.profileId === document.legacyOwnerId ? baseRoot : path.join(baseRoot, ".guanzizai", "workspaces", entry.profileId);
    return (await readLabels(root)).find((item) => item.id === entry.profileId);
  }));
  const send = (response: ServerResponse, status: number, value: unknown) => {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    response.end(JSON.stringify(value));
  };
  return async (request: IncomingMessage, response: ServerResponse) => {
    const authority = request.headers.host;
    if (request.headers["sec-fetch-site"] === "cross-site" || (request.headers.origin && request.headers.origin !== `http://${authority}`)) {
      send(response, 403, { error: "仅支持从票据簿页面操作" }); return;
    }
    try {
      if (request.method === "GET") {
        const document = await registry.read();
        if (!document) { send(response, 200, { initialized: false, legacyCandidates: (await readLabels(baseRoot)).map(({ aliasName: _name, ...label }) => label), sharing: await sharing.read(null) }); return; }
        const labels = await labelsFor(document);
        const profiles = document.profiles.map((entry, index) => ({ id: entry.profileId, label: labels[index]?.label ?? "未命名用户", avatar: labels[index]?.avatar ?? "🙂", ...(entry.alias ? { alias: entry.alias } : {}), ...(entry.state ? { state: entry.state } : {}) }));
        send(response, 200, { initialized: true, legacyOwnerId: document.legacyOwnerId, profiles, sharing: await sharing.read(document), recoverable: await findRecoverableWorkspaces(baseRoot) }); return;
      }
      if (request.method !== "POST") { send(response, 405, { error: "不支持的操作" }); return; }
      if (!request.headers["content-type"]?.startsWith("application/json")) { send(response, 415, { error: "需要 JSON 格式的请求" }); return; }
      let raw = "";
      for await (const chunk of request) {
        raw += chunk.toString();
        if (Buffer.byteLength(raw) > 16_384) { send(response, 413, { error: "请求过大" }); return; }
      }
      const body: unknown = JSON.parse(raw);
      const action = body && typeof body === "object" && "action" in body ? body.action : "register";
      if (typeof action === "string" && workspaceBusinessEvents.some(([event]) => event === action)) {
        response.once("finish", () => { try { onEvent?.(action, response.statusCode); } catch { /* 日志不影响业务 */ } });
      }
      if (!body || typeof body !== "object" || !("profileId" in body) || typeof body.profileId !== "string" || !(validProfileId(body.profileId) || ("action" in body && body.action === "set-ai-sharing" && body.profileId === "legacy"))) { send(response, 400, { error: "用户标识无效" }); return; }
      const document = await registry.read();
      if ("action" in body && body.action === "restore-user") {
        const result = await restoreWorkspace(baseRoot, body.profileId);
        send(response, 200, { restored: true, ...result }); return;
      }
      if ("action" in body && body.action === "delete-user") {
        if (!("confirmed" in body) || body.confirmed !== true) { send(response, 400, { error: "请先确认移入回收站" }); return; }
        await deleteWorkspace(baseRoot, body.profileId, { trash: trashOverride, credentials: credentialOverride });
        send(response, 200, { deleted: true }); return;
      }
      if ("action" in body && body.action === "assign-aliases") {
        if (!document || !document.profiles.some((profile) => profile.profileId === body.profileId)) { send(response, 403, { error: "用户未注册工作空间" }); return; }
        const labels = await labelsFor(document);
        const names = Object.fromEntries(document.profiles.map((entry, index) => [entry.profileId, labels[index]?.aliasName || "user"]));
        const updated = await registry.assignAliases(names);
        send(response, 200, { profiles: updated.profiles.map(({ profileId, alias }) => ({ id: profileId, alias })) }); return;
      }
      if ("action" in body && body.action === "set-ai-sharing") {
        if (body.profileId !== "legacy" && (!document || !document.profiles.some((profile) => profile.profileId === body.profileId))) { send(response, 403, { error: "用户未注册工作空间" }); return; }
        if (!("enabled" in body) || typeof body.enabled !== "boolean") { send(response, 400, { error: "共享设置无效" }); return; }
        const current = await sharing.read(document);
        let owner: string | null = null;
        if (body.enabled) {
          if (current.aiOwnerId?.startsWith("device-")) owner = current.aiOwnerId;
          else {
            const source = await resolveSharedAiOwner(baseRoot, body.profileId === "legacy" ? undefined : body.profileId) ?? { root: baseRoot, namespace: "" };
            owner = (await prepareDeviceAi(baseRoot, source, credentialOverride, { codexHome: path.dirname(cliSources.codex), opencodeData: path.dirname(cliSources.opencode), opencodeConfig: cliSources.opencodeConfig ?? path.join(path.dirname(cliSources.opencode), "config") })).namespace;
          }
        }
        send(response, 200, { sharing: await sharing.set(document, owner, current.aiOwnerId) }); return;
      }
      if ("action" in body && body.action === "migrate-legacy-credentials") {
        if (!document || document.legacyOwnerId !== body.profileId) { send(response, 403, { error: "仅旧库归属用户可迁移原有凭据" }); return; }
        const result = await migrateLegacyWorkspaceCredentials(credentials, document, body.profileId);
        send(response, 200, { migrated: result }); return;
      }
      if ("action" in body && body.action === "migrate-legacy-cli") {
        if (!document || document.legacyOwnerId !== body.profileId) { send(response, 403, { error: "仅旧库归属用户可迁移原有 CLI 登录" }); return; }
        const namespace = document.profiles.find((item) => item.profileId === body.profileId)?.credentialNamespace;
        if (!namespace) throw new Error("旧库用户不存在");
        const migrated = await migrateWorkspaceCliAuth(await prepareWorkspaceCli(baseRoot, namespace), cliSources);
        send(response, 200, { migrated }); return;
      }
      if ("action" in body && body.action !== "register") { send(response, 400, { error: "无效的用户目录操作" }); return; }
      if (!document && (!("confirmLegacyOwner" in body) || body.confirmLegacyOwner !== true)) { send(response, 409, { error: "须明确确认原票据库的归属用户" }); return; }
      const owner = document?.legacyOwnerId ?? body.profileId;
      let updated = await registry.update(owner, body.profileId);
      await createRegisteredWorkspaceService(baseRoot, updated, body.profileId);
      if ("displayName" in body && typeof body.displayName === "string" && body.displayName.trim()) {
        const labels = await labelsFor(updated);
        const names = Object.fromEntries(updated.profiles.map((entry, index) => [entry.profileId, entry.profileId === body.profileId ? body.displayName : labels[index]?.aliasName || "user"]));
        updated = await registry.assignAliases(names as Record<string, string>);
      }
      send(response, 200, { initialized: true, legacyOwnerId: updated.legacyOwnerId, profileId: body.profileId });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") { send(response, 409, { error: "用户目录正在更新，请重试" }); return; }
      if (error instanceof Error && ["该用户有任务正在运行，请等待结束后重试", "用户正在移入回收站", "系统未完成移动到回收站", "用户目录不存在，未删除用户"].includes(error.message)) { send(response, 409, { error: error.message }); return; }
      send(response, 500, { error: "无法读取或更新用户目录" });
    }
  };
}
