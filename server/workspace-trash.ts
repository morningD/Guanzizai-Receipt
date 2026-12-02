import { execFile } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { validProfileId } from "./workspace-context";

const execute = promisify(execFile);

/** 交给系统回收站；不以永久删除作为降级行为。 */
export async function moveToSystemTrash(target: string) {
  if (process.platform === "darwin") {
    // Finder can refuse local directories in cloud-synchronised Documents as
    // requiring a download. Foundation performs the system Trash operation
    // directly and reports failure without presenting a blocking Finder dialog.
    const script = 'use framework "Foundation"\non run argv\n set targetURL to current application\'s NSURL\'s fileURLWithPath:(item 1 of argv)\n set moved to current application\'s NSFileManager\'s defaultManager()\'s trashItemAtURL:targetURL resultingItemURL:(missing value) |error|:(missing value)\n if not (moved as boolean) then error "无法移入系统回收站"\nend run';
    await execute("/usr/bin/osascript", ["-e", script, target], { timeout: 60_000 });
  } else if (process.platform === "win32") {
    const script = "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:RECEIPT_TRASH_TARGET, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)";
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    await execute(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { timeout: 60_000, windowsHide: true, env: { ...process.env, RECEIPT_TRASH_TARGET: target } });
  } else throw new Error("当前系统尚不支持移动到回收站");
}

/** 仅允许移动独立工作空间目录；旧库与程序目录需单独迁移。 */
export async function checkedWorkspaceDirectory(baseRoot: string, profileId: string) {
  if (!path.isAbsolute(baseRoot) || !validProfileId(profileId)) throw new Error("无效的用户空间");
  const base = await realpath(baseRoot);
  const privateRoot = path.join(base, ".guanzizai");
  const spaces = path.join(privateRoot, "workspaces");
  const target = path.join(spaces, profileId);
  for (const directory of [privateRoot, spaces, target]) {
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("用户空间目录无效");
  }
  if (await realpath(target) !== target) throw new Error("用户空间目录不属于当前数据目录");
  return target;
}

export async function trashWorkspaceDirectory(baseRoot: string, profileId: string, trash = moveToSystemTrash) {
  const target = await checkedWorkspaceDirectory(baseRoot, profileId);
  await trash(target);
  try { await lstat(target); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  throw new Error("系统未完成移动到回收站");
}
