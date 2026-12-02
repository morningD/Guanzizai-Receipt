import type { IncomingMessage, ServerResponse } from "node:http";
import type { createCredentialStore } from "./credential-store";
import { createWorkspaceRegistryStore } from "./workspace-registry";
import { createRegisteredWorkspaceService } from "./workspace-service";
import { enterWorkspaceRequest } from "./workspace-lifecycle";

/** 实验性路径路由；调用方仍需负责本地会话认证，不能作为用户访问控制。 */
export function createWorkspaceDispatcher(baseRoot: string, credentials?: ReturnType<typeof createCredentialStore>) {
  const registry = createWorkspaceRegistryStore(baseRoot);
  const cache = new Map<string, ReturnType<typeof createRegisteredWorkspaceService>>();
  const dispatch = async (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const match = /^\/workspace\/(profile-default|user-[a-z0-9-]{1,100})(\/.*)$/.exec(url.pathname);
    if (!match) { next(); return; }
    const [, profileId, innerPath] = match;
    if (!innerPath.startsWith("/api/") && !innerPath.startsWith("/materials/")) { response.writeHead(404).end(); return; }
    const leave = enterWorkspaceRequest(baseRoot, profileId);
    if (!leave) { response.writeHead(409, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "用户正在移入回收站" })); return; }
    let responseDone = false, handlerDone = false;
    const releaseWhenDone = () => { if (responseDone && handlerDone) leave(); };
    const finishResponse = () => { responseDone = true; releaseWhenDone(); };
    response.once("close", finishResponse);
    response.once("finish", finishResponse);
    try {
      const document = await registry.read();
      if (!document || !document.profiles.some((profile) => profile.profileId === profileId)) {
        response.writeHead(403, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "用户未注册工作空间" }));
        return;
      }
      const entry = document.profiles.find((profile) => profile.profileId === profileId)!;
      if (entry.state === "deleting") { response.writeHead(409, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "用户正在移入回收站" })); return; }
      const cacheKey = `${profileId}:${entry.credentialNamespace}:${document.legacyOwnerId}`;
      let pending = cache.get(cacheKey);
      if (!pending) {
        pending = createRegisteredWorkspaceService(baseRoot, document, profileId, credentials, true);
        cache.set(cacheKey, pending);
        void pending.catch(() => { if (cache.get(cacheKey) === pending) cache.delete(cacheKey); });
      }
      const service = await pending;
      request.url = innerPath + url.search;
      await service.middleware(request, response, next);
    } catch {
      if (!response.headersSent) response.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "无法打开工作空间" }));
      else response.destroy();
    } finally { handlerDone = true; releaseWhenDone(); }
  };
  const flushLogs = async () => {
    const services = await Promise.allSettled(cache.values());
    await Promise.all(services.flatMap((result) => result.status === "fulfilled" ? [result.value.middleware.flushLogs()] : []));
  };
  return Object.assign(dispatch, { flushLogs });
}
