import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, link, lstat, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

async function checkedDirectory(directory: string, create: boolean) {
  if (create) {
    try { await mkdir(directory, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  }
  try {
    const stat = await lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("模板副本目录无效");
    return true;
  } catch (error) {
    if (!create && (error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function workspaceDirectory(root: string, namespace: string, folder: string, create: boolean) {
  if (!path.isAbsolute(root) || !/^[a-z0-9-]{1,100}$/.test(namespace)) throw new Error("模板工作空间无效");
  const canonical = await realpath(root);
  const digest = createHash("sha256").update(JSON.stringify([canonical, namespace, folder])).digest("hex");
  const base = path.join(tmpdir(), "guanzizai-workspace-templates");
  if (!await checkedDirectory(base, create)) return null;
  const target = path.join(base, digest);
  return await checkedDirectory(target, create) ? target : null;
}

/** 同一票据集重用草稿，不同工作空间拥有独立副本。 */
export async function workspaceTemplateCopy(root: string, namespace: string, folder: string, source: string, filename: string) {
  if (path.basename(filename) !== filename || !filename) throw new Error("模板文件名无效");
  const directory = (await workspaceDirectory(root, namespace, folder, true))!;
  const target = path.join(directory, filename);
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await copyFile(source, temporary, constants.COPYFILE_EXCL);
    try { await link(temporary, target); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  } finally { await rm(temporary, { force: true }); }
  const stat = await lstat(target);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("模板副本无效");
  return target;
}

export async function removeWorkspaceTemplates(root: string, namespace: string, folder: string) {
  const directory = await workspaceDirectory(root, namespace, folder, false);
  if (directory) await rm(directory, { recursive: true, force: true });
}
