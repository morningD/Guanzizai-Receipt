import { randomUUID } from "node:crypto";
import { copyFile, lstat, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { API_KEYCHAIN_SERVICE, workspaceCredentialService } from "./credential-services";
import { createCredentialStore } from "./credential-store";
import { prepareWorkspaceCli, workspaceCliEnvironment } from "./workspace-cli";
import { schoolCodeRoot } from "./school-runtime";
import { transferOpencodeCredentials } from "./opencode-auth-transfer";
import { readAiSettings, writeAiSettings } from "./settings";

type Source = { root: string; namespace: string };
type LegacyPaths = { codexHome: string; opencodeData: string; opencodeConfig: string };

async function privateDirectory(directory: string) {
  try { await mkdir(directory, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("共享 AI 目录无效");
}

async function copyOptional(source: string, target: string) {
  try {
    const stat = await lstat(source);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("AI 配置包含无效文件");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  await copyFile(source, target);
}

/** 制作独立的设备级 AI 副本；不改动来源用户或切换现有共享关系。 */
export async function prepareDeviceAi(baseRoot: string, source: Source, credentialOverride?: ReturnType<typeof createCredentialStore>, legacy?: LegacyPaths, transfer = transferOpencodeCredentials) {
  const namespace = `device-${randomUUID().replaceAll("-", "")}`;
  const app = path.join(baseRoot, ".guanzizai");
  const devices = path.join(app, "device-ai");
  await privateDirectory(app);
  await privateDirectory(devices);
  const root = path.join(devices, namespace);
  await privateDirectory(root);
  const target = await prepareWorkspaceCli(root, namespace);
  const sourceCli = source.namespace ? await prepareWorkspaceCli(source.root, source.namespace) : null;
  const sourceCodex = sourceCli?.codexHome ?? legacy?.codexHome ?? path.join(homedir(), ".codex");
  const sourceOpenData = sourceCli ? path.join(sourceCli.data, "opencode") : legacy?.opencodeData ?? path.join(homedir(), ".local", "share", "opencode");
  const sourceOpenConfig = sourceCli ? path.join(sourceCli.config, "opencode") : legacy?.opencodeConfig ?? path.join(homedir(), ".config", "opencode");
  const targetOpenData = path.join(target.data, "opencode");
  const targetOpenConfig = path.join(target.config, "opencode");
  const settings = await readAiSettings(source.root);
  if (settings) await writeAiSettings(root, settings);
  if (settings?.backend === "codex") {
    for (const name of ["auth.json", "models_cache.json"]) await copyOptional(path.join(sourceCodex, name), path.join(target.codexHome, name));
  }
  if (settings?.backend === "opencode") {
    for (const name of ["opencode.json", "opencode.jsonc"]) await copyOptional(path.join(sourceOpenConfig, name), path.join(targetOpenConfig, name));
    const db = path.join(sourceOpenData, "opencode.db");
    let dbExists = false;
    try {
      const stat = await lstat(db);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("OpenCode 数据库无效");
      dbExists = true;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    let legacyAuthExists = false;
    try {
      const auth = await lstat(path.join(sourceOpenData, "auth.json"));
      if (!auth.isFile() || auth.isSymbolicLink()) throw new Error("OpenCode 凭据文件无效");
      legacyAuthExists = true;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    if (dbExists || legacyAuthExists) {
      const sourceEnv = sourceCli ? workspaceCliEnvironment(sourceCli) : { ...workspaceCliEnvironment(target), XDG_DATA_HOME: path.dirname(sourceOpenData), XDG_CONFIG_HOME: path.dirname(sourceOpenConfig), OPENCODE_CONFIG_DIR: sourceOpenConfig };
      await transfer({ env: sourceEnv, cwd: sourceCli?.workingDirectory ?? target.workingDirectory }, { env: workspaceCliEnvironment(target), cwd: target.workingDirectory });
    }
  }
  const sourceStore = credentialOverride ?? createCredentialStore(source.root, schoolCodeRoot);
  const targetStore = credentialOverride ?? createCredentialStore(root, schoolCodeRoot);
  const sourceService = source.namespace ? workspaceCredentialService(API_KEYCHAIN_SERVICE, source.namespace) : API_KEYCHAIN_SERVICE;
  if (await sourceStore.has(sourceService)) {
    const apiKey = await sourceStore.read(sourceService);
    await targetStore.save(workspaceCredentialService(API_KEYCHAIN_SERVICE, namespace), apiKey);
  }
  return { root, namespace };
}
