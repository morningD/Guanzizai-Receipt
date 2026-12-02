import { execFile } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

/** Finder/登录项启动时 PATH 不一定包含用户安装目录。 */
export async function resolveOpencodeExecutable() {
  const direct = [process.env.OPENCODE_BIN, path.join(homedir(), ".opencode", "bin", "opencode"), path.join(homedir(), ".local", "bin", "opencode"), "/opt/homebrew/bin/opencode", "/usr/local/bin/opencode"].filter((candidate): candidate is string => Boolean(candidate));
  for (const candidate of direct) if (existsSync(candidate)) return candidate;
  try {
    const { stdout } = await execute(process.platform === "win32" ? "where.exe" : "which", ["opencode"], { timeout: 3_000 });
    const candidate = stdout.split(/\r?\n/).map((item) => item.trim()).find((item) => item && (process.platform !== "win32" || /\.exe$/i.test(item)) && existsSync(item));
    if (candidate) return candidate;
  } catch { /* Try nvm installations. */ }
  try {
    const nvmRoot = path.join(homedir(), ".nvm", "versions", "node");
    const versions = await fs.readdir(nvmRoot, { withFileTypes: true });
    const candidates = versions.filter((entry) => entry.isDirectory()).map((entry) => path.join(nvmRoot, entry.name, "bin", "opencode")).filter(existsSync).sort().reverse();
    if (candidates[0]) return candidates[0];
  } catch { /* nvm is optional. */ }
  throw new Error("未找到 opencode CLI；请安装 opencode，或设置 OPENCODE_BIN 为其绝对路径");
}
