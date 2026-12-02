import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { hasWorkspaceCodexAuth, migrateWorkspaceCliAuth, prepareWorkspaceCli, validateWorkspaceOpenCodeFiles, workspaceCliEnvironment } from "./workspace-cli";

it("CLI 目录和环境按用户隔离，迁移不覆盖目标或删除源", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "receipt-cli-"));
  try {
    const [one, two] = await Promise.all([prepareWorkspaceCli(root, "scope-a"), prepareWorkspaceCli(root, "scope-b")]);
    expect(one.codexHome).not.toBe(two.codexHome);
    expect(await hasWorkspaceCodexAuth(one)).toBe(false);
    const env = workspaceCliEnvironment(one, { PATH: "/bin", OPENAI_API_KEY: "secret", OPENCODE_API_KEY: "secret", CODEX_HOME: "/other-user" });
    expect(env.CODEX_HOME).toBe(one.codexHome);
    expect(env.XDG_DATA_HOME).toBe(one.data);
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.OPENCODE_API_KEY).toBeUndefined();
    const sourceCodex = path.join(root, "codex-fixture.json");
    const sourceOpenCode = path.join(root, "opencode-fixture.json");
    await writeFile(sourceCodex, "synthetic-codex");
    await writeFile(sourceOpenCode, "synthetic-opencode");
    expect(await migrateWorkspaceCliAuth(one, { codex: sourceCodex, opencode: sourceOpenCode })).toEqual({ codex: "copied", opencode: "copied" });
    expect(await hasWorkspaceCodexAuth(one)).toBe(true);
    await writeFile(path.join(one.codexHome, "auth.json"), "new-auth");
    expect(await migrateWorkspaceCliAuth(one, { codex: sourceCodex, opencode: sourceOpenCode })).toEqual({ codex: "preserved", opencode: "preserved" });
    expect(await readFile(path.join(one.codexHome, "auth.json"), "utf8")).toBe("new-auth");
    expect(await readFile(sourceCodex, "utf8")).toBe("synthetic-codex");
    await expect(readFile(path.join(two.codexHome, "auth.json"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("OpenCode 2 数据库存在时不把过期的旧文件误当成已迁移的登录", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "receipt-cli-v2-"));
  try {
    const cli = await prepareWorkspaceCli(root, "scope-a");
    const source = path.join(root, "legacy-auth.json");
    const database = path.join(root, "legacy-opencode.db");
    await writeFile(source, "stale-fixture");
    await writeFile(database, "synthetic-db");
    const sources = { codex: path.join(root, "missing"), opencode: source, opencodeDatabase: database };
    expect((await migrateWorkspaceCliAuth(cli, sources)).opencode).toBe("requires-login");
    await expect(readFile(path.join(cli.data, "opencode", "auth.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await rm(database);
    await writeFile(path.join(cli.data, "opencode", "opencode.db"), "synthetic-target-db");
    expect((await migrateWorkspaceCliAuth(cli, sources)).opencode).toBe("requires-login");
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.skipIf(process.platform === "win32")("拒绝符号链接形式的 CLI 目录和旧凭据", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "receipt-cli-links-"));
  const external = await mkdtemp(path.join(tmpdir(), "receipt-cli-external-"));
  try {
    await mkdir(path.join(root, ".guanzizai"));
    await symlink(external, path.join(root, ".guanzizai", "cli"));
    await expect(prepareWorkspaceCli(root, "scope-a")).rejects.toThrow();
    await rm(path.join(root, ".guanzizai", "cli"));
    const cli = await prepareWorkspaceCli(root, "scope-a");
    const source = path.join(external, "auth.json");
    await writeFile(source, "synthetic");
    const linkPath = path.join(root, "source-link");
    await symlink(source, linkPath);
    await expect(migrateWorkspaceCliAuth(cli, { codex: linkPath, opencode: path.join(root, "missing") })).rejects.toThrow();
    await symlink(source, path.join(cli.codexHome, "auth.json"));
    expect(await hasWorkspaceCodexAuth(cli)).toBe(false);
    await symlink(source, path.join(cli.data, "opencode", "opencode.db"));
    await expect(validateWorkspaceOpenCodeFiles(cli)).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); await rm(external, { recursive: true, force: true }); }
});
