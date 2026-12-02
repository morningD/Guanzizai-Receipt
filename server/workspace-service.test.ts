import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createWorkspaceRegistryStore } from "./workspace-registry";
import { createRegisteredWorkspaceService } from "./workspace-service";

describe("注册工作空间服务", () => {
  it("为注册用户构造独立服务，原库保留在原目录", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "receipt-workspace-service-"));
    try {
      await mkdir(path.join(root, "data"));
      await writeFile(path.join(root, "data", "existing.txt"), "legacy");
      const store = createWorkspaceRegistryStore(root);
      const registry = await store.update("user-owner", "user-other");
      const owner = await createRegisteredWorkspaceService(root, registry, "user-owner");
      const other = await createRegisteredWorkspaceService(root, registry, "user-other");
      expect(owner.context.isLegacy).toBe(true);
      expect(owner.context.dataRoot).toBe(await import("node:fs/promises").then((fs) => fs.realpath(root)));
      expect(other.context.dataRoot).toBe(path.join(owner.context.dataRoot, ".guanzizai", "workspaces", "user-other"));
      await expect(createRegisteredWorkspaceService(root, registry, "user-missing")).rejects.toThrow();
      await expect(createRegisteredWorkspaceService(root, { ...registry, profiles: [...registry.profiles, registry.profiles[0]] }, "user-owner")).rejects.toThrow();
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it.skipIf(process.platform === "win32")("拒绝用符号链接将用户工作空间指向目录外", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "receipt-workspace-service-"));
    const external = await mkdtemp(path.join(tmpdir(), "receipt-workspace-external-"));
    try {
      const registry = await createWorkspaceRegistryStore(root).update("user-owner", "user-other");
      await symlink(external, path.join(root, ".guanzizai", "workspaces"));
      await expect(createRegisteredWorkspaceService(root, registry, "user-other")).rejects.toThrow();
    } finally { await rm(root, { recursive: true, force: true }); await rm(external, { recursive: true, force: true }); }
  });
});
