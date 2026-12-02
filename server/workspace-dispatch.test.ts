import { createServer } from "node:http";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createWorkspaceRegistryStore } from "./workspace-registry";
import { createWorkspaceDispatcher } from "./workspace-dispatch";

describe("同一服务的用户工作空间路由", () => {
  it("并发窗口按路径读写不同工作空间，未知用户与未审查接口被拒绝", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "receipt-dispatch-"));
    await mkdir(path.join(root, "data"));
    await createWorkspaceRegistryStore(root).update("user-owner", "user-other");
    const dispatch = createWorkspaceDispatcher(root);
    const server = createServer((request, response) => { void dispatch(request, response, () => response.writeHead(404).end()); });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("test server unavailable");
    const origin = `http://127.0.0.1:${address.port}`;
    const request = (user: string, endpoint: string, options?: RequestInit) => fetch(`${origin}/workspace/${user}${endpoint}`, options);
    try {
      const put = (user: string, marker: string) => request(user, "/api/receipt-meta", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ metadata: { [`${marker}.pdf`]: { note: marker } } }) });
      expect((await Promise.all([put("user-owner", "owner"), put("user-other", "other")])).map((response) => response.status)).toEqual([200, 200]);
      const [owner, other] = await Promise.all([request("user-owner", "/api/receipt-meta").then((response) => response.json()), request("user-other", "/api/receipt-meta").then((response) => response.json())]);
      expect(owner).toEqual({ metadata: { "owner.pdf": { note: "owner" } } });
      expect(other).toEqual({ metadata: { "other.pdf": { note: "other" } } });
      expect((await request("user-missing", "/api/receipt-meta")).status).toBe(403);
      expect((await request("user-other", "/api/verify-school-sso?profileId=user-owner", { method: "POST" })).status).toBe(403);
      expect((await request("user-owner", "/api/settings?profileId=user-other")).status).toBe(403);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });
});
