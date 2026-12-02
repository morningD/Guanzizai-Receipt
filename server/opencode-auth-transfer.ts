import { spawn } from "node:child_process";
import { resolveOpencodeExecutable } from "./opencode-executable";

type CliEnvironment = { env: NodeJS.ProcessEnv; cwd: string };

/** 只通过官方凭据接口迁移账号，避免复制 OpenCode 数据库中的历史会话。 */
export async function transferOpencodeCredentials(source: CliEnvironment, target: CliEnvironment) {
  const executable = await resolveOpencodeExecutable();
  const run = (args: string[], config: CliEnvironment, input?: string) => new Promise<string>((resolve, reject) => {
    // 版本查询和导出无需输入；避免子进程先退出时向已关闭的管道写入空数据。
    const child = spawn(executable, args, { cwd: config.cwd, env: config.env, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"] });
    let output = "", settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (error) reject(error); else resolve(output);
    };
    const timer = setTimeout(() => { child.kill("SIGTERM"); finish(new Error("OpenCode 凭据迁移超时")); }, 30_000);
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
      if (output.length > 8 * 1024 * 1024) { child.kill("SIGTERM"); finish(new Error("OpenCode 凭据数据过大")); }
    });
    child.stdin?.on("error", () => finish(new Error("无法迁移 OpenCode 凭据")));
    child.once("error", () => finish(new Error("无法启动 OpenCode 凭据迁移")));
    child.once("close", (code) => finish(code === 0 ? undefined : new Error("无法迁移 OpenCode 凭据，请检查登录状态")));
    if (input !== undefined) child.stdin?.end(input);
  });
  const version = await run(["--version"], source);
  if (!/\bv2\./i.test(version)) throw new Error("共享 OpenCode 数据库需要 OpenCode 2.x");
  const exported = await run(["auth", "export", "--standalone"], source);
  try { JSON.parse(exported); } catch { throw new Error("OpenCode 返回了无效的凭据数据"); }
  await run(["auth", "import", "--standalone"], target, exported);
}
