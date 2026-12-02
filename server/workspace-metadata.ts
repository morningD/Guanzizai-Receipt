import { readFile } from "node:fs/promises";
import path from "node:path";

/** 按显式数据根读取材料元数据。缺失文件返回 found: false，格式错误继续抛出。 */
export async function readWorkspaceMetadata(dataRoot: string): Promise<{ found: true; value: unknown } | { found: false }> {
  if (!path.isAbsolute(dataRoot)) throw new Error("数据目录必须是绝对路径");
  try {
    return { found: true, value: JSON.parse(await readFile(path.join(dataRoot, "data", "receipt-meta.json"), "utf8")) as unknown };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { found: false };
    throw error;
  }
}
