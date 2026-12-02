import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveWorkspaceContext } from "./workspace-context";

describe("用户工作空间定位", () => {
  const base = path.resolve("/tmp/receipt-test-data");
  const registry = { legacyOwnerId: "user-owner", profileIds: ["user-owner", "user-other", "profile-default"] };
  it("原库由明确指定的用户继续使用，其他用户拥有各自目录", () => {
    expect(resolveWorkspaceContext(base, registry, "user-owner")).toEqual({ profileId: "user-owner", dataRoot: base, isLegacy: true });
    const other = resolveWorkspaceContext(base, registry, "user-other");
    expect(other).toEqual({ profileId: "user-other", dataRoot: path.join(base, ".guanzizai", "workspaces", "user-other"), isLegacy: false });
    expect(Object.isFrozen(other)).toBe(true);
    expect(resolveWorkspaceContext(base, registry, "profile-default").dataRoot).not.toBe(other.dataRoot);
  });
  it("拒绝未登记用户、伪造 ID、缺失的旧库归属及相对目录", () => {
    for (const id of ["user-missing", "../other", "user-a/../../x", "", "user-A"]) expect(() => resolveWorkspaceContext(base, registry, id)).toThrow();
    expect(() => resolveWorkspaceContext(base, { ...registry, legacyOwnerId: "user-missing" }, "user-owner")).toThrow();
    expect(() => resolveWorkspaceContext("relative", registry, "user-owner")).toThrow();
  });
});
