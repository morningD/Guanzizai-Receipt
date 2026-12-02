import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createWorkspaceRegistryStore } from "./workspace-registry";

describe("工作空间注册表", () => {
  it("明确旧库归属，用户命名空间持久且不覆盖其他用户", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "receipt-registry-"));
    try {
      const registry = createWorkspaceRegistryStore(root);
      expect(await registry.read()).toBeNull();
      const initial = await registry.update("user-owner", "user-owner");
      const later = await registry.update("user-owner", "user-other");
      expect(later.legacyOwnerId).toBe("user-owner");
      expect(later.profiles[0]).toEqual(initial.profiles[0]);
      expect(new Set(later.profiles.map((entry) => entry.credentialNamespace)).size).toBe(2);
      expect(await createWorkspaceRegistryStore(root).read()).toEqual(later);
      await expect(registry.update("user-other", "user-other")).rejects.toThrow("不能自动更改");
      await expect(registry.update("user-owner", "../other")).rejects.toThrow();
      expect(await registry.read()).toEqual(later);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it("旧用户与新用户分配稳定别名，重名时不覆盖", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "receipt-registry-alias-"));
    try {
      const store = createWorkspaceRegistryStore(root);
      await store.update("user-owner", "user-owner");
      await store.update("user-owner", "user-other");
      const result = await store.assignAliases({ "user-owner": "Zhang Xiao Ming", "user-other": "张小明" });
      expect(result.profiles.map((entry) => entry.alias)).toEqual(["zhangxiaoming", "zhangxiaoming~1"]);
      const renamed = await store.assignAliases({ "user-owner": "Different Name", "user-other": "Different Name" });
      expect(renamed.profiles.map((entry) => entry.alias)).toEqual(["zhangxiaoming", "zhangxiaoming~1"]);
      expect(renamed.profiles.map((entry) => entry.profileId)).toEqual(["user-owner", "user-other"]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it("删除流程先标记并可撤销；移除原库归属后不把原目录分配给其他用户", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "receipt-registry-delete-"));
    try {
      const store = createWorkspaceRegistryStore(root);
      await store.update("user-owner", "user-other");
      await store.assignAliases({ "user-owner": "同名", "user-other": "另一人" });
      expect((await store.deletionTransition("user-owner", "begin")).profiles[0].state).toBe("deleting");
      await expect(store.deletionTransition("user-owner", "begin")).rejects.toThrow();
      await store.deletionTransition("user-owner", "cancel");
      await store.deletionTransition("user-owner", "begin");
      const done = await store.deletionTransition("user-owner", "finish");
      expect(done.retiredLegacyOwner).toBe(true);
      expect(done.reservedAliases).toEqual(["tongming"]);
      expect(done.profiles.map((entry) => entry.profileId)).toEqual(["user-other"]);
      await expect(store.update("user-owner", "user-owner")).rejects.toThrow();
      expect((await store.update("user-owner", "user-new")).profiles.map((entry) => entry.profileId)).toEqual(["user-other", "user-new"]);
      expect((await store.assignAliases({ "user-new": "同名" })).profiles.at(-1)?.alias).toBe("tongming~1");
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it("并发写入被锁保护，损坏文件不会被覆盖", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "receipt-registry-"));
    try {
      const registry = createWorkspaceRegistryStore(root);
      await registry.update("user-owner", "user-owner");
      const results = await Promise.allSettled([registry.update("user-owner", "user-a"), registry.update("user-owner", "user-b")]);
      expect(results.some((result) => result.status === "fulfilled")).toBe(true);
      for (const result of results) if (result.status === "rejected") expect(result.reason.code).toBe("EEXIST");
      for (const id of ["user-a", "user-b"]) if (!(await registry.read())!.profiles.some((entry) => entry.profileId === id)) await registry.update("user-owner", id);
      expect((await registry.read())!.profiles).toHaveLength(3);
      const file = path.join(root, ".guanzizai", "workspaces.json");
      await writeFile(file, "{broken");
      await expect(registry.update("user-owner", "user-c")).rejects.toThrow();
      expect(await readFile(file, "utf8")).toBe("{broken");
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it.skipIf(process.platform === "win32")("拒绝把注册表写入目录外的符号链接", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "receipt-registry-"));
    const outside = await mkdtemp(path.join(tmpdir(), "receipt-registry-external-"));
    try {
      await mkdir(path.join(outside, "target"));
      await symlink(path.join(outside, "target"), path.join(root, ".guanzizai"));
      await expect(createWorkspaceRegistryStore(root).update("user-owner", "user-owner")).rejects.toThrow();
    } finally { await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); }
  });
});
