import { lstat, realpath } from "node:fs/promises";
import path from "node:path";

/** 检查现有文件或待创建目录的最近现存祖先，拒绝经符号链接离开本工作空间材料目录。 */
export async function isWorkspaceMaterialPath(root: string, target: string): Promise<boolean> {
  const rootPath = path.resolve(root);
  const targetPath = path.resolve(target);
  const relative = path.relative(rootPath, targetPath);
  if (relative !== "01_报销材料" && !relative.startsWith(`01_报销材料${path.sep}`)) return false;
  try {
    const realRoot = await realpath(rootPath);
    const materials = path.join(realRoot, "01_报销材料");
    let ancestor = targetPath;
    for (;;) {
      try {
        const resolved = await realpath(ancestor);
        if (ancestor === rootPath) return resolved === realRoot;
        return resolved === materials || resolved.startsWith(`${materials}${path.sep}`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
        // A dangling symlink exists even though realpath fails: it is not a safe missing directory.
        try { await lstat(ancestor); return false; } catch (statError) { if ((statError as NodeJS.ErrnoException).code !== "ENOENT") return false; }
        const parent = path.dirname(ancestor);
        if (parent === ancestor || (parent !== rootPath && !parent.startsWith(`${rootPath}${path.sep}`))) return false;
        ancestor = parent;
      }
    }
  } catch { return false; }
}

/** 用户私有资料目录不能经符号链接转到其他用户或其他目录。 */
export async function isWorkspaceProfilePath(root: string, profileId: string, target: string): Promise<boolean> {
  const base = path.resolve(root);
  const allowed = path.join(base, ".guanzizai", "user-profiles", profileId);
  const resolvedTarget = path.resolve(target);
  if (resolvedTarget !== allowed && !resolvedTarget.startsWith(`${allowed}${path.sep}`)) return false;
  try {
    await realpath(base);
    let current = resolvedTarget;
    while (current !== base) {
      try {
        const stat = await lstat(current);
        if (stat.isSymbolicLink()) return false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
      }
      current = path.dirname(current);
      if (current !== base && !current.startsWith(`${base}${path.sep}`)) return false;
    }
    return true;
  } catch { return false; }
}
