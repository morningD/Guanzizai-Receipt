import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveWorkspaceContext } from "./workspace-context";
import { readWorkspaceMetadata } from "./workspace-metadata";

describe("按工作空间读取元数据", () => {
  it("两个用户读取各自数据，缺失与损坏文件分别处理", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "receipt-workspace-"));
    try {
      const registry = { legacyOwnerId: "user-owner", profileIds: ["user-owner", "user-other"] };
      const owner = resolveWorkspaceContext(base, registry, "user-owner");
      const other = resolveWorkspaceContext(base, registry, "user-other");
      await mkdir(path.join(owner.dataRoot, "data"), { recursive: true });
      await mkdir(path.join(other.dataRoot, "data"), { recursive: true });
      await writeFile(path.join(owner.dataRoot, "data", "receipt-meta.json"), JSON.stringify({ metadata: { "owner.pdf": { amount: 1 } } }));
      expect(await readWorkspaceMetadata(other.dataRoot)).toEqual({ found: false });
      await writeFile(path.join(other.dataRoot, "data", "receipt-meta.json"), JSON.stringify({ metadata: { "other.pdf": { amount: 2 } } }));
      const [a, b] = await Promise.all([readWorkspaceMetadata(owner.dataRoot), readWorkspaceMetadata(other.dataRoot)]);
      expect(a).toEqual({ found: true, value: { metadata: { "owner.pdf": { amount: 1 } } } });
      expect(b).toEqual({ found: true, value: { metadata: { "other.pdf": { amount: 2 } } } });
      await writeFile(path.join(other.dataRoot, "data", "receipt-meta.json"), "{");
      await expect(readWorkspaceMetadata(other.dataRoot)).rejects.toThrow();
      expect(await readWorkspaceMetadata(owner.dataRoot)).toEqual(a);
    } finally { await rm(base, { recursive: true, force: true }); }
  });
});
