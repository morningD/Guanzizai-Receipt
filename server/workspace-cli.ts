import { constants } from "node:fs";
import { copyFile, link, lstat, mkdir, realpath, rm, chmod } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";

export type WorkspaceCli = { directory: string; workingDirectory: string; codexHome: string; config: string; data: string; state: string; cache: string };

async function privateDirectory(directory: string) {
  try { await mkdir(directory, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("CLI 工作空间目录无效");
}

/** 每个空间拥有独立的配置、凭据、运行目录；不读取或覆盖其他用户的目录。 */
export async function prepareWorkspaceCli(root: string, namespace: string): Promise<WorkspaceCli> {
  if (!path.isAbsolute(root) || !/^[a-z0-9-]{1,100}$/.test(namespace)) throw new Error("CLI 工作空间身份无效");
  const canonical = await realpath(root);
  const privateRoot = path.join(canonical, ".guanzizai");
  const cliRoot = path.join(privateRoot, "cli");
  const directory = path.join(cliRoot, namespace);
  const workingDirectory = path.join(directory, "work");
  const codexHome = path.join(directory, "codex");
  const config = path.join(directory, "config");
  const data = path.join(directory, "data");
  const state = path.join(directory, "state");
  const cache = path.join(directory, "cache");
  for (const item of [privateRoot, cliRoot, directory, workingDirectory, codexHome, config, data, state, cache]) await privateDirectory(item);
  for (const item of [config, data, state, cache]) await privateDirectory(path.join(item, "opencode"));
  return { directory, workingDirectory, codexHome, config, data, state, cache };
}

/** 不继承外部 AI 密钥或全局 CLI 配置，避免从服务进程环境串入另一账号。 */
export function workspaceCliEnvironment(cli: WorkspaceCli, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "Path", "SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL", "SSL_CERT_FILE", "SSL_CERT_DIR"]) {
    if (source[key] !== undefined) env[key] = source[key];
  }
  return {
    ...env, CODEX_HOME: cli.codexHome,
    XDG_CONFIG_HOME: cli.config, XDG_DATA_HOME: cli.data, XDG_STATE_HOME: cli.state, XDG_CACHE_HOME: cli.cache,
    OPENCODE_CONFIG_DIR: path.join(cli.config, "opencode"), OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1",
  };
}

export async function hasWorkspaceCodexAuth(cli: WorkspaceCli) {
  try {
    const stat = await lstat(path.join(cli.codexHome, "auth.json"));
    return stat.isFile() && !stat.isSymbolicLink();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** OpenCode 常用配置与凭据文件不得指向其他用户的目录。 */
export async function validateWorkspaceOpenCodeFiles(cli: WorkspaceCli) {
  const files = [
    ...["opencode.json", "opencode.jsonc"].map((name) => path.join(cli.config, "opencode", name)),
    ...["auth.json", "opencode.db", "opencode.db-wal", "opencode.db-shm"].map((name) => path.join(cli.data, "opencode", name)),
  ];
  for (const file of files) {
    try {
      const stat = await lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("OpenCode 用户配置或凭据文件无效");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

/** 仅用于明确归属于旧库用户的凭据迁移；已有目标永不覆盖。 */
export async function copyCliCredentialIfMissing(source: string, destination: string): Promise<"copied" | "preserved" | "unavailable"> {
  try {
    const sourceStat = await lstat(source);
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || sourceStat.size > 1024 * 1024) throw new Error("原 CLI 凭据文件无效");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "unavailable";
    throw error;
  }
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    await copyFile(source, temporary, constants.COPYFILE_EXCL);
    await chmod(temporary, 0o600);
    try { await link(temporary, destination); return "copied"; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") return "preserved"; throw error; }
  } finally { await rm(temporary, { force: true }); }
}

export async function migrateWorkspaceCliAuth(cli: WorkspaceCli, sources: { codex: string; opencode: string; opencodeDatabase?: string }) {
  const openCodeData = path.join(cli.data, "opencode");
  await privateDirectory(openCodeData);
  // OpenCode 2 stores its current accounts in SQLite; auth.json may be stale.
  // An existing target database has already completed the one-time import.
  const exists = async (file: string) => {
    try { await lstat(file); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
  };
  const needsLogin = (sources.opencodeDatabase && await exists(sources.opencodeDatabase)) || await exists(path.join(openCodeData, "opencode.db"));
  return {
    codex: await copyCliCredentialIfMissing(sources.codex, path.join(cli.codexHome, "auth.json")),
    opencode: needsLogin ? "requires-login" : await copyCliCredentialIfMissing(sources.opencode, path.join(openCodeData, "auth.json")),
  };
}
