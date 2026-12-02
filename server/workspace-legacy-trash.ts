import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { API_KEYCHAIN_SERVICE, SCHOOL_SSO_KEYCHAIN_SERVICE, workspaceCredentialService } from "./credential-services";
import { validProfileId } from "./workspace-context";

type LegacyPlan = { version: 1; profileId: string; namespace: string; moves: string[] };

async function statOptional(file: string) {
  try { return await lstat(file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

async function safeDirectory(directory: string) {
  try { await mkdir(directory, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("旧库暂存目录无效");
}

async function atomicJson(file: string, value: unknown) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  await rename(temporary, file);
}

function allowedMove(relative: string, profileId: string, namespace: string) {
  const parts = relative.split(/[\\/]/);
  if (parts.some((part) => !part || part === "." || part === "..")) return false;
  if (parts.length === 2 && parts[0] === "01_报销材料") return parts[1] !== "99_政策与模板";
  const services = [API_KEYCHAIN_SERVICE, workspaceCredentialService(API_KEYCHAIN_SERVICE, namespace), `${SCHOOL_SSO_KEYCHAIN_SERVICE}-${profileId}`, `${workspaceCredentialService(SCHOOL_SSO_KEYCHAIN_SERVICE, namespace)}-${profileId}`];
  const credentials = services.map((service) => `.guanzizai/credentials/${createHash("sha256").update(service).digest("hex")}.dpapi`);
  return new Set(["data", `.guanzizai/user-profiles/${profileId}`, `.guanzizai/cli/${namespace}`, ".guanzizai/first-run.json", ".guanzizai/ai-settings.json", ".guanzizai/opencode-models-cache.json", "elab_research/.auth", ...credentials]).has(parts.join("/"));
}

async function checkedParents(root: string, relative: string, create: boolean) {
  const parts = relative.split(/[\\/]/).slice(0, -1);
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    if (create) await safeDirectory(current);
    else {
      const stat = await lstat(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("旧库数据路径无效");
    }
  }
}

/** 旧库数据仍位于项目根目录；先按原相对路径放入用户专属目录，保留共享模板。 */
export async function stageLegacyWorkspace(baseRoot: string, profileId: string, namespace: string) {
  if (!path.isAbsolute(baseRoot) || !validProfileId(profileId) || !/^[a-f0-9]{32}$/.test(namespace)) throw new Error("旧库用户无效");
  baseRoot = await realpath(baseRoot);
  const privateRoot = path.join(baseRoot, ".guanzizai");
  const spaces = path.join(privateRoot, "workspaces");
  const stage = path.join(spaces, profileId);
  await safeDirectory(privateRoot);
  await safeDirectory(spaces);
  await safeDirectory(stage);
  const planFile = path.join(stage, ".legacy-trash-plan.json");
  let plan: LegacyPlan;
  if (await statOptional(planFile)) {
    const existing = await lstat(planFile);
    if (!existing.isFile() || existing.isSymbolicLink()) throw new Error("旧库暂存计划无效");
    plan = JSON.parse(await readFile(planFile, "utf8")) as LegacyPlan;
    if (plan.version !== 1 || plan.profileId !== profileId || plan.namespace !== namespace || !Array.isArray(plan.moves)) throw new Error("旧库暂存计划无效");
  } else {
    if ((await readdir(stage)).length) throw new Error("旧库暂存目录非空，请保留现状检查");
    const materials = path.join(baseRoot, "01_报销材料");
    const materialStat = await statOptional(materials);
    if (materialStat && (!materialStat.isDirectory() || materialStat.isSymbolicLink())) throw new Error("材料目录无效");
    const names = materialStat ? await readdir(materials) : [];
    const services = [API_KEYCHAIN_SERVICE, workspaceCredentialService(API_KEYCHAIN_SERVICE, namespace), `${SCHOOL_SSO_KEYCHAIN_SERVICE}-${profileId}`, `${workspaceCredentialService(SCHOOL_SSO_KEYCHAIN_SERVICE, namespace)}-${profileId}`];
    const credentials = services.map((service) => path.join(".guanzizai", "credentials", `${createHash("sha256").update(service).digest("hex")}.dpapi`));
    const candidates = ["data", ...names.filter((name) => name !== "99_政策与模板").map((name) => path.join("01_报销材料", name)), path.join(".guanzizai", "user-profiles", profileId), path.join(".guanzizai", "cli", namespace), ".guanzizai/first-run.json", ".guanzizai/ai-settings.json", ".guanzizai/opencode-models-cache.json", "elab_research/.auth", ...credentials];
    const moves = [] as string[];
    for (const relative of candidates) if (await statOptional(path.join(baseRoot, relative))) moves.push(relative);
    plan = { version: 1, profileId, namespace, moves };
    await writeFile(planFile, JSON.stringify(plan, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  }
  // A tampered or malformed plan must never move a path outside the library.
  if (new Set(plan.moves).size !== plan.moves.length) throw new Error("旧库暂存路径重复");
  for (const relative of plan.moves) {
    if (typeof relative !== "string" || path.isAbsolute(relative) || !allowedMove(relative, profileId, namespace)) throw new Error("旧库暂存路径无效");
    const source = path.join(baseRoot, relative), target = path.join(stage, relative);
    const [before, after] = await Promise.all([statOptional(source), statOptional(target)]);
    if (before && after) throw new Error("旧库暂存路径冲突，请保留现状检查");
    if (!before && !after) throw new Error("旧库暂存材料缺失，请保留现状检查");
    if (before) {
      await checkedParents(baseRoot, relative, false);
      if ((relative === "data" || relative.startsWith(".guanzizai/")) && before.isSymbolicLink()) throw new Error("旧库数据路径为符号链接");
      await checkedParents(stage, relative, true);
      await rename(source, target);
    }
  }
  const profileFile = path.join(privateRoot, "user-profiles", "profiles.json");
  const savedProfile = path.join(stage, ".guanzizai", "user-profiles", "profiles.json");
  await safeDirectory(path.dirname(profileFile));
  await checkedParents(stage, path.relative(stage, savedProfile), true);
  const existingSavedProfile = await statOptional(savedProfile);
  if (existingSavedProfile && (!existingSavedProfile.isFile() || existingSavedProfile.isSymbolicLink())) throw new Error("暂存的用户资料无效");
  if (!existingSavedProfile) {
    let profiles: Array<{ id?: string }> = [];
    try { profiles = JSON.parse(await readFile(profileFile, "utf8")) as typeof profiles; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    if (!Array.isArray(profiles)) throw new Error("用户资料格式无效");
    if (!profiles.some((item) => item?.id === profileId)) throw new Error("未找到旧库用户资料");
    await mkdir(path.dirname(savedProfile), { recursive: true });
    await writeFile(savedProfile, JSON.stringify(profiles.filter((item) => item?.id === profileId), null, 2) + "\n", { flag: "wx", mode: 0o600 });
  }
  const liveProfiles = await statOptional(profileFile);
  if (liveProfiles) {
    if (!liveProfiles.isFile() || liveProfiles.isSymbolicLink()) throw new Error("用户资料文件无效");
    const profiles = JSON.parse(await readFile(profileFile, "utf8")) as Array<{ id?: string }>;
    if (!Array.isArray(profiles)) throw new Error("用户资料格式无效");
    if (profiles.some((item) => item?.id === profileId)) await atomicJson(profileFile, profiles.filter((item) => item?.id !== profileId));
  }
  return { stage, plan };
}

/** 未移入回收站时可按计划恢复原始位置，不覆盖任何新文件。 */
export async function rollbackLegacyWorkspace(baseRoot: string, profileId: string, namespace: string) {
  if (!path.isAbsolute(baseRoot) || !validProfileId(profileId) || !/^[a-f0-9]{32}$/.test(namespace)) throw new Error("旧库用户无效");
  baseRoot = await realpath(baseRoot);
  const stage = path.join(baseRoot, ".guanzizai", "workspaces", profileId);
  await checkedParents(baseRoot, path.relative(baseRoot, stage), false);
  const stageStat = await lstat(stage);
  if (!stageStat.isDirectory() || stageStat.isSymbolicLink()) throw new Error("旧库暂存目录无效");
  const planFile = path.join(stage, ".legacy-trash-plan.json");
  const stat = await lstat(planFile);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("旧库暂存计划无效");
  const plan = JSON.parse(await readFile(planFile, "utf8")) as LegacyPlan;
  if (plan.version !== 1 || plan.profileId !== profileId || plan.namespace !== namespace || !Array.isArray(plan.moves) || new Set(plan.moves).size !== plan.moves.length) throw new Error("旧库暂存计划无效");
  for (const relative of [...plan.moves].reverse()) {
    if (typeof relative !== "string" || path.isAbsolute(relative) || !allowedMove(relative, profileId, namespace)) throw new Error("旧库暂存路径无效");
    const source = path.join(baseRoot, relative), target = path.join(stage, relative);
    let [before, after] = await Promise.all([statOptional(source), statOptional(target)]);
    if (before && after && before.isDirectory() && !before.isSymbolicLink() && after.isDirectory() && !after.isSymbolicLink() && !(await readdir(source)).length) {
      await rmdir(source); before = null;
    }
    if (before && after) throw new Error("旧库恢复路径冲突，请保留现状检查");
    if (!before && !after) throw new Error("旧库恢复材料缺失，请保留现状检查");
    if (after) {
      await checkedParents(stage, relative, false);
      await checkedParents(baseRoot, relative, true);
      await rename(target, source);
    }
  }
  const profileFile = path.join(baseRoot, ".guanzizai", "user-profiles", "profiles.json");
  const savedProfile = path.join(stage, ".guanzizai", "user-profiles", "profiles.json");
  const saved = await statOptional(savedProfile);
  if (saved) {
    if (!saved.isFile() || saved.isSymbolicLink()) throw new Error("暂存的用户资料无效");
    const originals = JSON.parse(await readFile(savedProfile, "utf8")) as Array<{ id?: string }>;
    let current: Array<{ id?: string }> = [];
    try {
      const currentStat = await lstat(profileFile);
      if (!currentStat.isFile() || currentStat.isSymbolicLink()) throw new Error("用户资料文件无效");
      current = JSON.parse(await readFile(profileFile, "utf8")) as typeof current;
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    if (!Array.isArray(current) || !Array.isArray(originals)) throw new Error("用户资料格式无效");
    if (!current.some((item) => item?.id === profileId)) await atomicJson(profileFile, [...current, ...originals]);
  }
}

/** 仅清理已恢复后本工具留下的计划和副本；任何未知文件都保留。 */
export async function cleanupLegacyStage(baseRoot: string, profileId: string) {
  if (!path.isAbsolute(baseRoot) || !validProfileId(profileId)) throw new Error("旧库用户无效");
  const root = await realpath(baseRoot);
  const stage = path.join(root, ".guanzizai", "workspaces", profileId);
  await checkedParents(root, path.relative(root, stage), false);
  const stat = await lstat(stage);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("旧库暂存目录无效");
  const allowed = new Set([".legacy-trash-plan.json", ".guanzizai/user-profiles/profiles.json", ".guanzizai/workspace-recovery.json"]);
  const files: string[] = [], dirs: string[] = [];
  const walk = async (directory: string) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      const relative = path.relative(stage, file).split(path.sep).join("/");
      if (entry.isDirectory() && !entry.isSymbolicLink()) { await walk(file); dirs.push(file); }
      else if (entry.isFile() && allowed.has(relative)) files.push(file);
      else throw new Error("旧库暂存目录包含其他文件，未自动清理");
    }
  };
  await walk(stage);
  for (const file of files) await rm(file);
  for (const directory of dirs) await rmdir(directory);
  await rmdir(stage);
}
