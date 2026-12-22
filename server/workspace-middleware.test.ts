import { createServer, type Server } from "node:http";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildSubmitPlan, createLocalMaterialsMiddleware } from "./local-materials";
import { prepareWorkspaceCli } from "./workspace-cli";
import { removeWorkspaceTemplates, workspaceTemplateCopy } from "./workspace-templates";

const secretValues = new Map<string, string>();
const testMiddleware = new WeakMap<Server, ReturnType<typeof createLocalMaterialsMiddleware>>();
async function closeTestServer(server: Server) {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  const middleware = testMiddleware.get(server);
  middleware?.stopTimers();
  await middleware?.flushLogs();
}
const mockCredentials = {
  read: async (service: string) => { const value = secretValues.get(service); if (!value) throw new Error("missing"); return value; },
  save: async (service: string, value: string) => { secretValues.set(service, value); },
  has: async (service: string) => secretValues.has(service),
  saveIfMissing: async (service: string, value: string) => { if (secretValues.has(service)) return false; secretValues.set(service, value); return true; },
};
async function serve(root: string, profileId: string, namespace: string): Promise<{ server: Server; url: string }> {
  const middleware = createLocalMaterialsMiddleware({ experimentalWorkspaceRoot: root, experimentalWorkspaceProfileId: profileId, experimentalCredentialNamespace: namespace, experimentalCredentials: mockCredentials });
  const server = createServer((request, response) => { void middleware(request, response, () => response.writeHead(404).end()); });
  testMiddleware.set(server, middleware);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("test server unavailable");
  return { server, url: `http://127.0.0.1:${address.port}` };
}

describe("实验性工作空间接口", () => {
  it("日常递交清单以票据集及费用组生成参考摘要", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "receipt-daily-summary-"));
    try {
      await mkdir(path.join(root, "data"), { recursive: true });
      const title = "2026 年 10 月日常票据";
      await writeFile(path.join(root, "data/receipt-lines.json"), JSON.stringify({ lines: [
        { id: "original", title, kind: "日常", folder: "receipts" },
        { id: "split", title: `${title}·低值易耗设备`, kind: "日常", folder: "receipts" },
      ] }));
      await writeFile(path.join(root, "data/reimbursement-model.json"), JSON.stringify({ sets: [], expenses: [{ id: "e", setId: "original", typeId: "low-value-gear", amountCny: 100 }], evidence: [], links: [] }));
      const groupPlan = await buildSubmitPlan(root, "original", "张三", "", "低值易耗设备");
      const splitPlan = await buildSubmitPlan(root, "split", "张三", "");
      expect(groupPlan.summary).toBe(`${title}·低值易耗设备`);
      expect(splitPlan.summary).toBe(groupPlan.summary);
      expect(groupPlan.formFields).toContainEqual({ label: "参考摘要（财务系统自动生成）", value: groupPlan.summary });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("签名和会员凭证保存失败写入当前用户的脱敏业务日志", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "receipt-profile-log-"));
    const [one, two] = await Promise.all([serve(path.join(base, "a"), "user-a", "profile-log-a"), serve(path.join(base, "b"), "user-b", "profile-log-b")]);
    try {
      for (const endpoint of ["user-signature", "membership-document"]) {
        const response = await fetch(`${one.url}/api/${endpoint}?filename=secret.pdf`, { method: "POST", body: "secret-content" });
        expect(response.status).toBe(403);
      }
      const report = await (await fetch(`${one.url}/api/diagnostics`)).json();
      for (const event of ["signature-save", "membership-save"]) {
        expect(report.events).toContainEqual(expect.objectContaining({ scope: "settings", event, status: 403, failureCategory: "permission_denied" }));
      }
      expect(JSON.stringify(report)).not.toMatch(/secret/);
      const other = await (await fetch(`${two.url}/api/diagnostics`)).json();
      expect(other.events.some((event: { event: string }) => ["signature-save", "membership-save"].includes(event.event))).toBe(false);
    } finally {
      await Promise.all([one, two].map(({ server }) => closeTestServer(server)));
      await rm(base, { recursive: true, force: true });
    }
  });
  it.skipIf(process.platform === "win32")("重启后仅从一致的完成证据和实时草稿恢复状态", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "receipt-draft-recovery-"));
    const jobId = "online-11111111-1111-4111-8111-111111111111";
    const config = { lineId: "line-a", invoicePaths: ["receipts/a.pdf"], autoSubmit: false, summary: "测试差旅" };
    const logs = path.join(root, "data", "autobx_logs");
    const evidence = path.join(logs, "evidence", "20261207_120000_full");
    const fakePython = path.join(root, "fake-python");
    await writeFile(fakePython, '#!/bin/sh\nprintf \'##DRAFTS##[{"id":"1","text":"4123456 测试差旅 100.00"}]\\n\'\n');
    await chmod(fakePython, 0o700);
    const previous = process.env.RECEIPT_PYTHON_BIN;
    process.env.RECEIPT_PYTHON_BIN = fakePython;
    await mkdir(evidence, { recursive: true });
    await writeFile(path.join(root, "data", "receipt-lines.json"), JSON.stringify({ lines: [{ id: "line-a", folder: "receipts" }] }));
    await writeFile(path.join(logs, `online_${jobId}.json`), JSON.stringify(config));
    await writeFile(path.join(evidence, "summary.json"), JSON.stringify({ status: "DRAFT-READY", billNo: "4123456", config: { ...config, summary: "其他" } }));
    const service = await serve(root, "user-a", "draft-recovery-a");
    try {
      expect((await fetch(`${service.url}/api/online-submit-status?jobId=${jobId}`)).status).toBe(404);
      await writeFile(path.join(evidence, "summary.json"), JSON.stringify({ status: "DRAFT-READY", billNo: "4123456", config }));
      let result: { state?: string; billNo?: string } = {};
      for (let attempt = 0; attempt < 100; attempt++) {
        result = await (await fetch(`${service.url}/api/online-submit-status?jobId=${jobId}`)).json();
        if (result.state !== "running") break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(result).toMatchObject({ state: "awaiting", billNo: "4123456" });
      const staleJobId = "online-22222222-2222-4222-8222-222222222222";
      await writeFile(path.join(logs, `online_${staleJobId}.json`), JSON.stringify(config));
      await writeFile(fakePython, "#!/bin/sh\nprintf '##DRAFTS##[]\\n'\n");
      let stale: { state?: string } = {};
      for (let attempt = 0; attempt < 100; attempt++) {
        stale = await (await fetch(`${service.url}/api/online-submit-status?jobId=${staleJobId}`)).json();
        if (stale.state !== "running") break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(stale.state).toBe("failed");
    } finally {
      if (previous === undefined) delete process.env.RECEIPT_PYTHON_BIN; else process.env.RECEIPT_PYTHON_BIN = previous;
      await closeTestServer(service.server);
      await rm(root, { recursive: true, force: true });
    }
  });
  it.skipIf(process.platform === "win32")("工资刷新运行中返回逐月进度，结束后保留结果", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "receipt-df-progress-"));
    const fakePython = path.join(root, "fake-python");
    await writeFile(fakePython, '#!/bin/sh\nprintf \'{"month":"2020-01","status":"started"}\\n\'\nsleep 1\nprintf \'{"month":"2020-01","status":"fetched"}\\n\'\n');
    await chmod(fakePython, 0o700);
    const previous = process.env.RECEIPT_PYTHON_BIN;
    process.env.RECEIPT_PYTHON_BIN = fakePython;
    const service = await serve(root, "user-a", "df-progress-a");
    try {
      const response = await fetch(`${service.url}/api/df-refresh`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ months: ["2020-01"] }) });
      const { jobId } = await response.json();
      let running: { state?: string; progress?: Record<string, string> } = {};
      for (let i = 0; i < 40; i++) {
        running = await (await fetch(`${service.url}/api/df-refresh-status?jobId=${jobId}`)).json();
        if (running.progress?.['2020-01'] === 'started') break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(running).toMatchObject({ state: 'running', progress: { '2020-01': 'started' } });
      let done: typeof running = {};
      for (let i = 0; i < 100; i++) {
        done = await (await fetch(`${service.url}/api/df-refresh-status?jobId=${jobId}`)).json();
        if (done.state !== 'running') break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(done).toMatchObject({ state: 'completed', progress: { '2020-01': 'fetched' } });
    } finally {
      if (previous === undefined) delete process.env.RECEIPT_PYTHON_BIN; else process.env.RECEIPT_PYTHON_BIN = previous;
      await closeTestServer(service.server);
      await rm(root, { recursive: true, force: true });
    }
  });
  it.skipIf(process.platform === "win32")("同一用户不能同时启动两次工资刷新", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "receipt-df-job-lock-"));
    const fakePython = path.join(root, "fake-python");
    await writeFile(fakePython, "#!/bin/sh\nsleep 1\n");
    await chmod(fakePython, 0o700);
    const previous = process.env.RECEIPT_PYTHON_BIN;
    process.env.RECEIPT_PYTHON_BIN = fakePython;
    const service = await serve(root, "user-a", "df-lock-a");
    try {
      const start = () => fetch(`${service.url}/api/df-refresh`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ months: ["2020-01"] }) });
      const results = await Promise.all([start(), start()]);
      expect(results.map((response) => response.status).sort()).toEqual([202, 409]);
      const job = await results.find((response) => response.status === 202)!.json();
      for (let attempt = 0; attempt < 100; attempt++) {
        const status = await (await fetch(`${service.url}/api/df-refresh-status?jobId=${job.jobId}`)).json();
        if (status.state !== "running") break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    } finally {
      if (previous === undefined) delete process.env.RECEIPT_PYTHON_BIN; else process.env.RECEIPT_PYTHON_BIN = previous;
      await closeTestServer(service.server);
      await rm(root, { recursive: true, force: true });
    }
  });
  it("仅接收受限前端异常并写入当前用户日志", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "receipt-client-log-"));
    const [one, two] = await Promise.all([serve(path.join(base, "a"), "user-a", "client-a"), serve(path.join(base, "b"), "user-b", "client-b")]);
    const send = (body: unknown, headers: Record<string, string> = {}) => fetch(`${one.url}/api/client-log`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    try {
      expect((await send({ event: "render-error" })).status).toBe(204);
      expect((await send({ event: "window-error", detail: "private" })).status).toBe(400);
      expect((await send({ event: "private" })).status).toBe(400);
      expect((await send({ event: "window-error" }, { Origin: "http://evil.invalid" })).status).toBe(403);
      expect((await send({ event: "window-error", data: "x".repeat(600) })).status).toBe(413);
      const [a, b] = await Promise.all([one, two].map(async ({ url }) => (await (await fetch(`${url}/api/diagnostics`)).json()).events));
      expect(a.filter((entry: { scope: string }) => entry.scope === "ui")).toEqual([expect.objectContaining({ event: "render-error", level: "error" })]);
      expect(JSON.stringify(a)).not.toContain("private");
      expect(b.some((entry: { scope: string }) => entry.scope === "ui")).toBe(false);
      for (let i = 0; i < 26; i++) expect((await send({ event: "window-error" })).status).toBe(204);
      expect((await send({ event: "window-error" })).status).toBe(429);
    } finally {
      await Promise.all([one.server, two.server].map(closeTestServer));
      await rm(base, { recursive: true, force: true });
    }
  });
  it("主要业务请求记录可读结果、脱敏并按用户隔离", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "receipt-business-log-"));
    const roots = [path.join(base, "a"), path.join(base, "b")];
    await Promise.all(roots.map((root) => mkdir(path.join(root, "data"), { recursive: true })));
    const [one, two] = await Promise.all([serve(roots[0], "user-a", "log-a"), serve(roots[1], "user-b", "log-b")]);
    try {
      const send = (route: string, body: unknown) => fetch(`${one.url}${route}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      expect((await send("/api/df/month", { year: 2026, month: 1, values: { salary: 987654321 } })).status).toBe(200);
      expect((await send("/api/df/month", { year: 2026, month: 13, values: { secret: 987654321 } })).status).toBe(400);
      expect((await send("/api/receipt-lines", { lines: [{ id: "private-line", title: "private-title", kind: "差旅" }] })).status).toBe(200);
      const [a, b] = await Promise.all([one, two].map(async ({ url }) => (await (await fetch(`${url}/api/diagnostics`)).json()).events));
      const entries = a.filter((item: { scope: string; event: string }) => item.scope === "df" && item.event === "month-save");
      expect(entries.map((item: { status: number }) => item.status)).toEqual([200, 400]);
      expect(entries[1].failureCategory).toBe("invalid_input");
      expect(entries.every((item: { traceId?: string }) => item.traceId)).toBe(true);
      expect(JSON.stringify(entries)).not.toContain("987654321");
      expect(a).toContainEqual(expect.objectContaining({ scope: "receipt-lines", event: "added", addedCount: 1 }));
      expect(JSON.stringify(a)).not.toMatch(/private-line|private-title/);
      expect(b.some((item: { scope: string }) => item.scope === "df")).toBe(false);
    } finally {
      await Promise.all([one.server, two.server].map(closeTestServer));
      await rm(base, { recursive: true, force: true });
    }
  });
  it.skipIf(process.platform === "win32")("预算后台任务记录最终失败而不泄露脚本输出", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "receipt-budget-log-"));
    const fakePython = path.join(root, "fake-python");
    await writeFile(fakePython, "#!/bin/sh\nprintf 'private-script-output' >&2\nexit 7\n");
    await chmod(fakePython, 0o700);
    const previous = process.env.RECEIPT_PYTHON_BIN;
    process.env.RECEIPT_PYTHON_BIN = fakePython;
    const service = await serve(root, "user-a", "budget-a");
    try {
      const response = await fetch(`${service.url}/api/budgets-refresh`, { method: "POST" });
      expect(response.status).toBe(202);
      const { jobId } = await response.json();
      let state = "running";
      for (let i = 0; i < 500 && state === "running"; i++) {
        state = (await (await fetch(`${service.url}/api/budgets-refresh-status?jobId=${jobId}`)).json()).state;
        if (state === "running") await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(state).toBe("failed");
      const events = (await (await fetch(`${service.url}/api/diagnostics`)).json()).events.filter((item: { scope: string }) => item.scope === "budget");
      expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ event: "refresh", status: 202 }), expect.objectContaining({ event: "refresh-failed", exitCode: 7 })]));
      expect(JSON.stringify(events)).not.toContain("private-script-output");
    } finally {
      if (previous === undefined) delete process.env.RECEIPT_PYTHON_BIN; else process.env.RECEIPT_PYTHON_BIN = previous;
      await closeTestServer(service.server);
      await rm(root, { recursive: true, force: true });
    }
  });
  it("学生津贴操作写入当前用户的脱敏日志", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "receipt-labor-log-"));
    const labor = path.join(root, "data", "labor");
    await mkdir(labor, { recursive: true });
    await writeFile(path.join(labor, "months.json"), JSON.stringify({ months: { "2026-10": { generatedAt: "2026-10-01" } } }));
    const service = await serve(root, "user-a", "labor-a");
    const send = (route: string, method: string, body: unknown) => fetch(`${service.url}${route}`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    try {
      expect((await send("/api/labor/roster", "PUT", { members: [{ name: "私密姓名", studentId: "私密学号", amount: 987654321 }] })).status).toBe(200);
      expect((await send("/api/labor/confirm", "POST", { month: "2026-10", confirmed: true })).status).toBe(200);
      expect((await send("/api/labor/confirm", "POST", { month: "2026-10", confirmed: false })).status).toBe(200);
      expect((await send("/api/labor/confirm", "POST", { month: "invalid" })).status).toBe(400);
      expect((await send("/api/labor/settings", "PUT", { enabled: false })).status).toBe(200);
      const report = await (await fetch(`${service.url}/api/diagnostics`)).json();
      const events = report.events.filter((event: { scope: string }) => event.scope === "labor");
      expect(events.map((event: { event: string }) => event.event)).toEqual(expect.arrayContaining(["roster-saved", "confirmed", "confirmation-cancelled", "confirm-failed", "disabled"]));
      expect(JSON.stringify(events)).not.toMatch(/私密姓名|私密学号|987654321|2026-10/);
    } finally {
      await closeTestServer(service.server);
      await rm(root, { recursive: true, force: true });
    }
  });
  it("持久化凭证关联变化时仅记录数量，不记录票据标识", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "receipt-match-log-"));
    await mkdir(path.join(root, "data"), { recursive: true });
    const model = { sets: [{ id: "fixture-set", folder: "01_报销材料/10_办理中/fixture" }], expenses: [{ id: "private-expense", setId: "fixture-set", typeId: "office-supplies" }], evidence: [{ id: "private-evidence", path: "01_报销材料/10_办理中/fixture/private.pdf", typeId: "invoice" }], links: [] as Array<{ evidenceId: string; expenseId: string; role: string }> };
    await writeFile(path.join(root, "data/reimbursement-model.json"), JSON.stringify(model));
    const service = await serve(root, "user-a", "match-a");
    try {
      const response = await fetch(`${service.url}/api/model-state`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...model, links: [{ evidenceId: "private-evidence", expenseId: "private-expense", role: "invoice" }] }) });
      expect(response.status).toBe(200);
      const report = await (await fetch(`${service.url}/api/diagnostics`)).json();
      const event = report.events.find((item: { scope: string; event: string }) => item.scope === "matching" && item.event === "links-changed");
      expect(event).toMatchObject({ addedCount: 1, removedCount: 0, operationId: response.headers.get("X-Receipt-Operation-Id") });
      expect(JSON.stringify(event)).not.toContain("private-");
    } finally {
      await closeTestServer(service.server);
      await rm(root, { recursive: true, force: true });
    }
  });
  it.skipIf(process.platform === "win32")("OpenCode 2 请求和模型列表使用当前用户的独立环境与服务", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "receipt-opencode-scope-"));
    const roots = [path.join(base, "a"), path.join(base, "b")];
    await Promise.all(roots.map(async (root) => {
      await mkdir(path.join(root, "data"), { recursive: true });
      await writeFile(path.join(root, "data/reimbursement-model.json"), JSON.stringify({ sets: [{ id: "same-line", title: "fixture" }], expenses: [], evidence: [], links: [] }));
    }));
    const fake = path.join(base, "opencode");
    await writeFile(fake, `#!/bin/sh\nif [ "$1" = "--version" ]; then printf 'opencode v2.3.2\\n'; exit 0; fi\ncase "$*" in *--standalone*) ;; *) exit 3;; esac\nif [ "$1" = "models" ]; then printf 'fixture/model\\n'; exit 0; fi\nkey=none\nif [ -n "$OPENAI_API_KEY" ]; then key="$OPENAI_API_KEY"; fi\nprintf '{"type":"text","part":{"type":"text","text":"%s|%s"}}\\n' "$XDG_DATA_HOME" "$key"\n`);
    await chmod(fake, 0o700);
    const previousBin = process.env.OPENCODE_BIN, previousKey = process.env.OPENAI_API_KEY;
    process.env.OPENCODE_BIN = fake; process.env.OPENAI_API_KEY = "must-not-leak";
    const [one, two] = await Promise.all([serve(roots[0], "user-a", "open-a"), serve(roots[1], "user-b", "open-b")]);
    try {
      const responses = await Promise.all([one, two].map(({ url }) => fetch(`${url}/api/ask-ai`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ setId: "same-line", question: "测试", backend: "opencode" }) })));
      expect(responses.map((response) => response.status)).toEqual([200, 200]);
      const answers = await Promise.all(responses.map(async (response) => (await response.json()).answer as string));
      for (const [index, answer] of answers.entries()) {
        const cli = await prepareWorkspaceCli(roots[index], index ? "open-b" : "open-a");
        expect(answer).toBe(`${cli.data}|none`);
      }
      const lists = await Promise.all([one, two].map(({ url }) => fetch(`${url}/api/ai-models?backend=opencode`)));
      expect(lists.map((response) => response.status)).toEqual([200, 200]);
      for (const response of lists) expect((await response.json()).models[0].id).toBe("fixture/model");
    } finally {
      if (previousBin === undefined) delete process.env.OPENCODE_BIN; else process.env.OPENCODE_BIN = previousBin;
      if (previousKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previousKey;
      await Promise.all([one.server, two.server].map((server) => closeTestServer(server)));
      await rm(base, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("发票识别队列查询和清理使用各自用户的学校运行环境", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "receipt-invoice-queue-"));
    const roots = [path.join(base, "a"), path.join(base, "b")];
    await Promise.all(roots.map((root) => mkdir(root)));
    const fake = path.join(base, "fake-python");
    await writeFile(fake, `#!/bin/sh\nclean=false\nfor arg in "$@"; do if [ "$arg" = "--clean" ]; then clean=true; fi; done\nprintf '{"profile":"%s","namespace":"%s","root":"%s","clean":%s}\\n' "$RECEIPT_WORKSPACE_PROFILE_ID" "$RECEIPT_WORKSPACE_CREDENTIAL_NAMESPACE" "$RECEIPT_DATA_ROOT" "$clean"\n`);
    await chmod(fake, 0o700);
    const previous = process.env.RECEIPT_PYTHON_BIN;
    process.env.RECEIPT_PYTHON_BIN = fake;
    const [one, two] = await Promise.all([serve(roots[0], "user-a", "queue-a"), serve(roots[1], "user-b", "queue-b")]);
    try {
      const results = await Promise.all([
        fetch(`${one.url}/api/invoice-queue-status`),
        fetch(`${two.url}/api/invoice-queue-clean`, { method: "POST" }),
      ]);
      const payloads = await Promise.all(results.map((response) => response.json()));
      expect(payloads).toEqual([
        { profile: "user-a", namespace: "queue-a", root: roots[0], clean: false },
        { profile: "user-b", namespace: "queue-b", root: roots[1], clean: true },
      ]);
    } finally {
      if (previous === undefined) delete process.env.RECEIPT_PYTHON_BIN; else process.env.RECEIPT_PYTHON_BIN = previous;
      await Promise.all([one.server, two.server].map((server) => closeTestServer(server)));
      await rm(base, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("Codex 请求使用各自登录目录，不继承服务进程里的 API 密钥", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "receipt-codex-scope-"));
    const roots = [path.join(base, "a"), path.join(base, "b")];
    await Promise.all(roots.map(async (root, index) => {
      await mkdir(path.join(root, "data"), { recursive: true });
      await writeFile(path.join(root, "data/reimbursement-model.json"), JSON.stringify({ sets: [{ id: "same-line", title: `user-${index}` }], expenses: [], evidence: [], links: [] }));
      const cli = await prepareWorkspaceCli(root, `codex-${index}`);
      await writeFile(path.join(cli.codexHome, "auth.json"), `synthetic-auth-${index}`);
    }));
    const fake = path.join(base, "fake-codex");
    await writeFile(fake, '#!/bin/sh\nkey=none\nif [ -n "$OPENAI_API_KEY" ]; then key="$OPENAI_API_KEY"; fi\nprintf "codex\\n%s|%s\\ntokens used\\n" "$CODEX_HOME" "$key"\n');
    await chmod(fake, 0o700);
    const previousBinary = process.env.CODEX_BIN, previousKey = process.env.OPENAI_API_KEY;
    process.env.CODEX_BIN = fake;
    process.env.OPENAI_API_KEY = "synthetic-must-not-leak";
    const [one, two] = await Promise.all([serve(roots[0], "user-a", "codex-0"), serve(roots[1], "user-b", "codex-1")]);
    try {
      const responses = await Promise.all([one, two].map(({ url }) => fetch(`${url}/api/ask-ai`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ setId: "same-line", question: "测试", backend: "codex" }) })));
      expect(responses.map((response) => response.status)).toEqual([200, 200]);
      const answers = await Promise.all(responses.map(async (response) => (await response.json()).answer as string));
      expect(answers[0]).toContain("codex-0/codex|none");
      expect(answers[1]).toContain("codex-1/codex|none");
      expect(answers.join()).not.toContain("synthetic-must-not-leak");
      const secondCli = await prepareWorkspaceCli(roots[1], "codex-1");
      await rm(path.join(secondCli.codexHome, "auth.json"));
      const missing = await fetch(`${two.url}/api/ask-ai`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ setId: "same-line", question: "测试", backend: "codex" }) });
      expect(missing.status).toBe(500);
      expect((await missing.json()).error).toContain("当前用户尚未配置 Codex 登录");
    } finally {
      if (previousBinary === undefined) delete process.env.CODEX_BIN; else process.env.CODEX_BIN = previousBinary;
      if (previousKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previousKey;
      await Promise.all([one, two].map(({ server }) => closeTestServer(server)));
      await rm(base, { recursive: true, force: true });
    }
  }, 15_000);

  it("AI 模型、后端测试和说明任务使用当前用户的密钥和任务表", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "receipt-ai-scope-"));
    const roots = [path.join(base, "a"), path.join(base, "b")];
    await Promise.all(roots.map((root) => mkdir(root)));
    const [one, two] = await Promise.all([serve(roots[0], "user-a", "ai-scope-a"), serve(roots[1], "user-b", "ai-scope-b")]);
    const used: string[] = [];
    const ai = createServer((request, response) => {
      used.push(request.headers.authorization ?? "");
      request.resume();
      const payload = request.url?.endsWith("/models") ? { data: [{ id: "model-fixture" }] } : { choices: [{ message: { content: "有" } }] };
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(payload));
    });
    await new Promise<void>((resolve) => ai.listen(0, "127.0.0.1", resolve));
    const address = ai.address();
    if (!address || typeof address === "string") throw new Error("test AI unavailable");
    const post = (url: string, endpoint: string, value: unknown) => fetch(`${url}${endpoint}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) });
    try {
      await Promise.all([one, two].flatMap(({ url }, index) => [
        post(url, "/api/ai-settings", { backend: "api", model: "model-fixture", apiBaseUrl: `http://127.0.0.1:${address.port}/v1` }),
        post(url, "/api/ai-api-key", { apiKey: `ai-scope-key-${index}` }),
      ]));
      const models = await Promise.all([one, two].map(({ url }) => fetch(`${url}/api/ai-models?backend=api`)));
      expect(models.map((response) => response.status)).toEqual([200, 200]);
      expect((await models[0].json()).models[0].id).toBe("model-fixture");
      const notes = await Promise.all([
        post(one.url, "/api/ai-traffic-note", { backend: "api", profileId: "user-a", context: "虚构行程", background: true }),
        post(two.url, "/api/ai-rebooking-note", { backend: "api", profileId: "user-b", context: "虚构改签", background: true }),
      ]);
      expect(notes.map((response) => response.status)).toEqual([202, 202]);
      const ids = await Promise.all(notes.map(async (response) => (await response.json()).jobId as string));
      expect((await fetch(`${two.url}/api/ai-traffic-note-status?jobId=${ids[0]}`)).status).toBe(404);
      for (const [index, { url }] of [one, two].entries()) {
        let job: { state?: string } = {};
        for (let attempt = 0; attempt < 100; attempt++) {
          job = await (await fetch(`${url}/api/ai-traffic-note-status?jobId=${ids[index]}`)).json();
          if (job.state !== "running") break;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(job.state).toBe("completed");
      }
      const noteReports = await Promise.all([one, two].map(async ({ url }) => (await (await fetch(`${url}/api/diagnostics`)).json()).events.filter((event: { scope: string }) => event.scope === "notes")));
      expect(noteReports[0]).toEqual(expect.arrayContaining([expect.objectContaining({ event: "traffic", status: 202 }), expect.objectContaining({ event: "traffic-completed" })]));
      expect(noteReports[1]).toEqual(expect.arrayContaining([expect.objectContaining({ event: "rebooking", status: 202 }), expect.objectContaining({ event: "rebooking-completed" })]));
      expect(JSON.stringify(noteReports)).not.toMatch(/虚构行程|虚构改签|ai-scope-key/);
      const before = used.length;
      expect((await post(one.url, "/api/ai-traffic-note", { backend: "api", profileId: "user-b", context: "不应发送" })).status).toBe(403);
      expect(used).toHaveLength(before);
      const initialHealth = await Promise.all([one, two].map(async ({ url }) => (await (await fetch(`${url}/api/ai-health`)).json()).status));
      expect(initialHealth).toEqual(["unknown", "unknown"]);
      const tested = await post(one.url, "/api/ai-backend-test-stream", { backend: "api", model: "model-fixture", baseUrl: `http://127.0.0.1:${address.port}/v1` });
      expect(tested.status).toBe(200);
      expect(await tested.text()).toContain('"key":"vision"');
      const healthOne = await (await fetch(`${one.url}/api/ai-health`)).json();
      const healthTwo = await (await fetch(`${two.url}/api/ai-health`)).json();
      expect(["success", "failed"]).toContain(healthOne.status);
      expect(healthTwo.status).toBe("unknown");
      await post(one.url, "/api/ai-settings", { backend: "off", model: "", apiBaseUrl: "" });
      expect((await (await fetch(`${one.url}/api/ai-health`)).json()).status).toBe("unconfigured");
      expect(used.filter((value) => value === "Bearer ai-scope-key-0").length).toBeGreaterThanOrEqual(3);
      expect(used.filter((value) => value === "Bearer ai-scope-key-1").length).toBeGreaterThanOrEqual(2);
    } finally {
      await Promise.all([one.server, two.server, ai].map((server) => closeTestServer(server)));
      await rm(base, { recursive: true, force: true });
    }
  }, 15_000);

  it.skipIf(process.platform === "win32")("拆分票据集前检查所有材料，不能移动其他空间的文件", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "receipt-workspace-split-"));
    const roots = [path.join(base, "a"), path.join(base, "b")];
    const folder = "01_报销材料/10_办理中/2026_测试";
    const receipt = `${folder}/测试发票.pdf`;
    await Promise.all(roots.map(async (root, index) => {
      await Promise.all(["data", folder].map((directory) => mkdir(path.join(root, directory), { recursive: true })));
      await writeFile(path.join(root, receipt), `invoice-${index}`);
      await writeFile(path.join(root, "data/reimbursement-model.json"), JSON.stringify({ sets: [{ id: "same-line", title: "测试", kind: "日常", status: "active", createdAt: "2026-10-04", folder, requirements: [], groups: [] }], expenses: [{ id: "expense", setId: "same-line", typeId: "cloud-service", amountCny: 100 }], evidence: [{ id: "evidence", path: receipt, typeId: "invoice" }], links: [{ evidenceId: "evidence", expenseId: "expense", role: "invoice" }] }));
      await writeFile(path.join(root, "data/receipt-lines.json"), JSON.stringify({ lines: [{ id: "same-line", folder }] }));
      await writeFile(path.join(root, "data/receipt-meta.json"), JSON.stringify({ metadata: { [receipt]: { note: `user-${index}` } } }));
    }));
    const one = await serve(roots[0], "user-a", "split-a");
    const post = () => fetch(`${one.url}/api/split-line`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sourceLineId: "same-line", expenseIds: ["expense"] }) });
    try {
      await rm(path.join(roots[0], receipt));
      await symlink(path.join(roots[1], receipt), path.join(roots[0], receipt));
      expect((await post()).status).toBe(403);
      expect(await readFile(path.join(roots[1], receipt), "utf8")).toBe("invoice-1");
      await rm(path.join(roots[0], receipt));
      await writeFile(path.join(roots[0], receipt), "invoice-0");
      const response = await post();
      expect(response.status).toBe(200);
      const result = await response.json();
      expect(result.moved).toBe(1);
      expect(result.line.createdAt).toBe("2026-10-04");
      expect(await readFile(path.join(roots[0], result.folder, "测试发票.pdf"), "utf8")).toBe("invoice-0");
      expect(await readFile(path.join(roots[1], receipt), "utf8")).toBe("invoice-1");
      const other = JSON.parse(await readFile(path.join(roots[1], "data/reimbursement-model.json"), "utf8"));
      expect(other.sets).toHaveLength(1);
      expect(other.expenses[0].setId).toBe("same-line");
    } finally {
      await closeTestServer(one.server);
      await rm(base, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("HC 提交后核对审核状态并下载已通过的单据", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "receipt-hc-autoprint-"));
    const folder = "01_报销材料/10_办理中/测试";
    const invoice = `${folder}/2026_商户_设备_发票.pdf`;
    await mkdir(path.join(base, folder), { recursive: true });
    await mkdir(path.join(base, "data/budgets"), { recursive: true });
    await writeFile(path.join(base, invoice), "synthetic pdf");
    await writeFile(path.join(base, "data/budgets/project-1.json"), JSON.stringify({ projectName: "项目" }));
    await writeFile(path.join(base, "data/receipt-lines.json"), JSON.stringify({ lines: [{ id: "line", title: "测试", kind: "日常", folder, projectId: "project-1" }] }));
    await writeFile(path.join(base, "data/reimbursement-model.json"), JSON.stringify({ sets: [{ id: "line", folder }], expenses: [{ id: "expense", setId: "line", typeId: "low-value-gear", amountCny: 100 }], evidence: [{ id: "invoice", path: invoice, workflowNodeId: "low-value-gear-invoice", extracted: { amount: 100, invoiceNumber: "123456789" } }, { id: "payment", typeId: "payment-proof", extracted: { amount: 100, currency: "CNY" } }], links: [{ expenseId: "expense", evidenceId: "payment", role: "payment" }] }));
    const fake = path.join(base, "fake-python");
    const printed = `${folder}/2026-12-08_elab_HC1234567_资产入账单_CNY100.00.pdf`;
    await writeFile(fake, `#!/bin/sh
case "$*" in
 *auto_elab_hc_e2e.py*) printf 'BZDBH=HC1234567\n##ELABSUBMITTED##\n';;
 *sync_elab_hc_status.py*) printf '{"HC1234567":{"status":"已审核","total":"100","wid":"123456789012"}}\n';;
 *print_elab_bill.py*) printf '%%PDF-test' > "$RECEIPT_DATA_ROOT/${printed}"; printf 'OK: ${printed}\n';;
esac
`);
    await chmod(fake, 0o700);
    const previous = process.env.RECEIPT_PYTHON_BIN;
    process.env.RECEIPT_PYTHON_BIN = fake;
    const app = await serve(base, "user-a", "elab-a");
    try {
      const response = await fetch(`${app.url}/api/elab-hc-submit`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lineId: "line", plan: { bills: [{ invoiceFile: invoice, dj: "100", sl: "1" }] } }) });
      expect(response.status).toBe(200);
      const { jobId } = await response.json();
      let job: { state: string; log: string[] } = { state: "running", log: [] };
      for (let attempt = 0; attempt < 500 && job.state === "running"; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        job = await (await fetch(`${app.url}/api/elab-hc-status?jobId=${jobId}`)).json();
      }
      expect(job.state).toBe("submitted");
      expect(job.log.join("\n")).toContain("已审核通过，报账单已下载或已存在");
      expect(await readFile(path.join(base, printed), "utf8")).toBe("%PDF-test");
      const lines = JSON.parse(await readFile(path.join(base, "data/receipt-lines.json"), "utf8"));
      expect(lines.lines[0].elabBills[0].status).toBe("approved");
      const metadata = JSON.parse(await readFile(path.join(base, "data/receipt-meta.json"), "utf8"));
      expect(metadata.metadata[printed].classifiedWorkflowNodeId).toBe("low-value-gear-elab");
    } finally {
      if (previous === undefined) delete process.env.RECEIPT_PYTHON_BIN; else process.env.RECEIPT_PYTHON_BIN = previous;
      await closeTestServer(app.server);
      await rm(base, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("elab 填报按用户隔离任务、材料与回填金额", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "receipt-elab-scope-"));
    const roots = [path.join(base, "a"), path.join(base, "b")];
    const folder = "01_报销材料/10_办理中/2026_测试";
    const files = [`${folder}/2026_商户_扩展坞_发票.pdf`, `${folder}/云服务收据.pdf`];
    await Promise.all(roots.map(async (root, index) => {
      await Promise.all(["data/budgets", folder].map((directory) => mkdir(path.join(root, directory), { recursive: true })));
      await writeFile(path.join(root, files[index]), "synthetic pdf");
      await writeFile(path.join(root, "data/budgets/project-1.json"), JSON.stringify({ projectName: "测试项目" }));
      await writeFile(path.join(root, "data/receipt-lines.json"), JSON.stringify({ lines: [{ id: "same-line", title: "测试票据", kind: "日常", folder, projectId: "project-1" }] }));
      await writeFile(path.join(root, "data/reimbursement-model.json"), JSON.stringify({ sets: [{ id: "same-line", folder }], expenses: [{ id: `expense-${index}`, setId: "same-line", typeId: index ? "cloud-service" : "low-value-gear", amountCny: index ? 250 : 100, merchant: "测试" }], evidence: [{ id: "invoice", path: files[index], workflowNodeId: index ? "cloud-invoice" : "low-value-gear-invoice", extracted: { amount: 100, invoiceNumber: "123456789" } }, { id: "payment", typeId: "payment-proof", extracted: { amount: index ? 9.99 : 100, currency: index ? "USD" : "CNY" } }], links: [{ expenseId: `expense-${index}`, evidenceId: "payment", role: "payment" }], exchangeRates: [{ currency: "USD", cnyRate: 7.1234, effectiveDate: "2026-12-07", updatedAt: "2026-12-08", source: "online" }] }));
    }));
    const fakePython = path.join(base, "fake-python");
    await writeFile(fakePython, '#!/bin/sh\nprintf "%s|%s\\n" "$RECEIPT_WORKSPACE_PROFILE_ID" "$RECEIPT_WORKSPACE_CREDENTIAL_NAMESPACE" >> "$RECEIPT_DATA_ROOT/spawn-test"\ncase "$*" in\n *auto_elab_hc_e2e.py*) printf \'BZDBH=HC1234567\\n\';;\n *auto_elab_csf_e2e.py*) printf \'##BILL##CSF7654321\\n\';;\nesac\n');
    await chmod(fakePython, 0o700);
    const previous = process.env.RECEIPT_PYTHON_BIN;
    process.env.RECEIPT_PYTHON_BIN = fakePython;
    const [one, two] = await Promise.all([serve(roots[0], "user-a", "elab-a"), serve(roots[1], "user-b", "elab-b")]);
    const post = (url: string, endpoint: string, body: unknown) => fetch(`${url}${endpoint}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    try {
      const csfPlanResponse = await fetch(`${two.url}/api/elab-csf-plan?lineId=same-line`);
      expect(csfPlanResponse.status).toBe(200);
      const csfPlan = (await csfPlanResponse.json()).plan;
      const starts = await Promise.all([post(one.url, "/api/elab-hc-submit", { lineId: "same-line", autoSubmit: false, plan: { bills: [{ invoiceFile: files[0], dj: "100", sl: "1" }] } }), post(two.url, "/api/elab-csf-submit", { lineId: "same-line", autoSubmit: false, plan: { bills: csfPlan.bills } })]);
      expect(starts.map((response) => response.status)).toEqual([200, 200]);
      const [hcId, csfId] = await Promise.all(starts.map(async (response) => (await response.json()).jobId as string));
      expect((await fetch(`${two.url}/api/elab-hc-status?jobId=${hcId}`)).status).toBe(404);
      expect((await fetch(`${one.url}/api/elab-csf-status?jobId=${csfId}`)).status).toBe(404);
      for (const [index, root] of roots.entries()) {
        let bill: { billNo?: string; amountCny?: number; system?: string } | undefined;
        for (let attempt = 0; attempt < 500; attempt++) {
          bill = JSON.parse(await readFile(path.join(root, "data/receipt-lines.json"), "utf8")).lines[0].elabBills?.[0];
          if (bill) break;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(bill).toMatchObject(index ? { billNo: "CSF7654321", amountCny: 71.16, system: "wxzc", detailSnapshot: [{ expenseId: "expense-1", paidCurrency: "USD", paidAmount: 9.99, rateDate: "2026-12-07", rateValue: "7.123", dj: "71.16" }] } : { billNo: "HC1234567", amountCny: 100, system: "zcgl" });
        if (index === 1) {
          const stale = JSON.parse(await readFile(path.join(root, "data/receipt-lines.json"), "utf8"));
          delete stale.lines[0].elabBills[0].detailSnapshot;
          const staleWrite = await fetch(`${two.url}/api/receipt-lines`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(stale) });
          expect(staleWrite.status).toBe(200);
          const saved = JSON.parse(await readFile(path.join(root, "data/receipt-lines.json"), "utf8"));
          expect(saved.lines[0].elabBills[0].detailSnapshot[0]).toMatchObject({ paidCurrency: "USD", rateDate: "2026-12-07", rateValue: "7.123" });
        }
        expect(await readFile(path.join(root, "spawn-test"), "utf8")).toContain(index ? "user-b|elab-b" : "user-a|elab-a");
        const report = await (await fetch(`${index ? two.url : one.url}/api/diagnostics`)).json();
        const operationId = starts[index].headers.get("X-Receipt-Operation-Id");
        const scope = index ? "elab-csf" : "elab-hc";
        const start = report.events.find((event: { operationId?: string; scope: string; event: string }) => event.operationId === operationId && event.scope === scope && event.event === "start");
        const step = report.events.find((event: { operationId?: string; scope: string; event: string }) => event.operationId === operationId && event.scope === "span" && event.event === `receipt.${scope}`);
        expect(step).toMatchObject({ traceId: start.traceId, parentSpanId: start.spanId, durationMs: expect.any(Number) });
        expect(report.events.some((event: { scope: string; event: string }) => event.scope === scope && event.event === "bill-registered")).toBe(true);
      }
      const cross = `${folder}/外部收据.pdf`;
      await symlink(path.join(roots[0], files[0]), path.join(roots[1], cross));
      const modelFile = path.join(roots[1], "data/reimbursement-model.json");
      const model = JSON.parse(await readFile(modelFile, "utf8"));
      model.evidence.push({ id: "cross", path: cross, workflowNodeId: "cloud-invoice" });
      await writeFile(modelFile, JSON.stringify(model));
      await writeFile(path.join(roots[1], "data/receipt-lines.json"), JSON.stringify({ lines: [{ id: "same-line", folder }] }));
      expect((await fetch(`${two.url}/api/elab-csf-plan?lineId=same-line`)).status).toBe(400);
    } finally {
      if (previous === undefined) delete process.env.RECEIPT_PYTHON_BIN; else process.env.RECEIPT_PYTHON_BIN = previous;
      await Promise.all([one, two].map(({ server }) => closeTestServer(server)));
      await rm(base, { recursive: true, force: true });
    }
  }, 15_000);

  it.skipIf(process.platform === "win32")("递交清单从铁路票原文生成差旅摘要和附件说明", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "receipt-rail-plan-"));
    const folder = "01_报销材料/10_办理中/测试会议";
    const go = `${folder}/go.pdf`, back = `${folder}/back.pdf`, returnProof = `${folder}/return.png`;
    await mkdir(path.join(root, folder), { recursive: true });
    await mkdir(path.join(root, "data"), { recursive: true });
    await Promise.all([go, back, returnProof].map((file) => writeFile(path.join(root, file), "synthetic")));
    await writeFile(path.join(root, "data", "receipt-lines.json"), JSON.stringify({ lines: [{ id: "rail", title: "测试会议", kind: "国内差旅", folder }] }));
    await writeFile(path.join(root, "data", "receipt-meta.json"), JSON.stringify({ metadata: { [go]: { classifiedRequirementId: "transport-invoice" }, [back]: { classifiedRequirementId: "transport-invoice" }, [returnProof]: { classifiedRequirementId: "return-transport" } } }));
    await writeFile(path.join(root, "data", "reimbursement-model.json"), JSON.stringify({ sets: [], expenses: [], evidence: [], links: [] }));
    const bin = path.join(root, "bin");
    await mkdir(bin);
    await writeFile(path.join(bin, "pdftotext"), '#!/bin/sh\ncase "$1" in *go.pdf) printf "电子发票（铁路电子客票）\\n开票日期:2026年12月07日\\n上海虹桥站 G456 武汉站\\n2026年12月04日 13:54开\\n票价:￥366.00\\n";; *) printf "电子发票（铁路电子客票）\\n开票日期:2026年12月07日\\n武汉站 G454 上海虹桥站\\n2026年12月06日 15:00开\\n票价:￥394.00\\n";; esac\n');
    await chmod(path.join(bin, "pdftotext"), 0o700);
    const fakePython = path.join(bin, "python");
    await writeFile(fakePython, "#!/bin/sh\nprintf '##DRAFTS##[]\\n'\n");
    await chmod(fakePython, 0o700);
    const oldPath = process.env.PATH, oldPython = process.env.RECEIPT_PYTHON_BIN;
    process.env.PATH = `${bin}${path.delimiter}${oldPath ?? ""}`;
    process.env.RECEIPT_PYTHON_BIN = fakePython;
    const service = await serve(root, "user-rail", "rail-test");
    try {
      const response = await fetch(`${service.url}/api/online-submit-plan?lineId=rail&name=${encodeURIComponent("张三")}&homeCity=${encodeURIComponent("上海")}`);
      expect(response.status).toBe(200);
      const { plan } = await response.json();
      expect(plan.summary).toBe("张三武汉差旅");
      expect(plan.attachmentDesc).toContain("2026-12-04 至 2026-12-06，共 3 天");
      expect(plan.attachmentDesc).toContain("返程交通凭证");
      expect(plan.attachmentDesc).not.toContain("去程交通凭证");
      expect(plan.invoiceCount).toBe(2);
    } finally {
      process.env.PATH = oldPath;
      if (oldPython === undefined) delete process.env.RECEIPT_PYTHON_BIN; else process.env.RECEIPT_PYTHON_BIN = oldPython;
      await closeTestServer(service.server);
      await rm(root, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("线上递交按用户隔离计划、草稿任务和确认结果", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "receipt-submit-scope-"));
    const roots = [path.join(base, "a"), path.join(base, "b")];
    const folder = "01_报销材料/10_办理中/2026_测试";
    const invoice = `${folder}/发票.pdf`;
    await Promise.all(roots.map(async (root) => {
      await Promise.all(["data", folder].map((directory) => mkdir(path.join(root, directory), { recursive: true })));
      await writeFile(path.join(root, invoice), "synthetic pdf");
      await writeFile(path.join(root, "data", "receipt-lines.json"), JSON.stringify({ lines: [{ id: "same-line", title: "测试票据", kind: "日常", folder, delivery: { campus: "普陀", approver: "测试" } }] }));
      await writeFile(path.join(root, "data", "receipt-meta.json"), JSON.stringify({ metadata: { [invoice]: { classifiedRequirementId: "office-supplies-invoice" } } }));
      await writeFile(path.join(root, "data", "reimbursement-model.json"), JSON.stringify({ sets: [{ id: "same-line", title: "测试票据", kind: "日常", folder, status: "active" }], expenses: [], evidence: [], links: [] }));
    }));
    const fakePython = path.join(base, "fake-python");
    await writeFile(fakePython, '#!/bin/sh\nprintf "%s|%s\\n" "$RECEIPT_WORKSPACE_PROFILE_ID" "$RECEIPT_WORKSPACE_CREDENTIAL_NAMESPACE" >> "$RECEIPT_DATA_ROOT/spawn-test"\ncase "$*" in\n *auto_bx_e2e_full.py*) printf \'##DRAFTS##[]\\n\';;\n *daily_bx_draft.py*) if [ "$RECEIPT_WORKSPACE_PROFILE_ID" = user-a ]; then printf \'##BILL##1234567\\n\'; else printf \'##BILL##7654321\\n\'; fi;;\n *submit_draft.py*) printf \'##SUBMITTED##\\n\';;\nesac\n');
    await chmod(fakePython, 0o700);
    const previous = process.env.RECEIPT_PYTHON_BIN;
    process.env.RECEIPT_PYTHON_BIN = fakePython;
    const [one, two] = await Promise.all([serve(roots[0], "user-a", "submit-a"), serve(roots[1], "user-b", "submit-b")]);
    const post = (url: string, endpoint: string, body: unknown) => fetch(`${url}${endpoint}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    try {
      const plans = await Promise.all([one, two].map(({ url }) => fetch(`${url}/api/online-submit-plan?lineId=same-line`)));
      expect(plans.map((response) => response.status)).toEqual([200, 200]);
      for (const { url } of [one, two]) {
        let check: { state?: string } = {};
        for (let attempt = 0; attempt < 500; attempt++) {
          check = await (await fetch(`${url}/api/draft-check?lineId=same-line`)).json();
          if (check.state === "clean") break;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(check.state).toBe("clean");
      }
      const starts = await Promise.all([one, two].map(({ url }) => post(url, "/api/online-submit", { lineId: "same-line", plan: { autoSubmit: "false" } })));
      expect(starts.map((response) => response.status)).toEqual([200, 200]);
      const ids = await Promise.all(starts.map(async (response) => (await response.json()).jobId as string));
      expect(ids[0]).not.toBe(ids[1]);
      expect((await fetch(`${two.url}/api/online-submit-status?jobId=${ids[0]}`)).status).toBe(404);
      for (const [index, { url }] of [one, two].entries()) {
        let job: { state?: string; billNo?: string } = {};
        for (let attempt = 0; attempt < 500; attempt++) {
          job = await (await fetch(`${url}/api/online-submit-status?jobId=${ids[index]}`)).json();
          if (job.state !== "running") break;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(job.state).toBe("awaiting");
        expect(job.billNo).toBe(index ? "7654321" : "1234567");
        const report = await (await fetch(`${url}/api/diagnostics`)).json();
        const operationId = starts[index].headers.get("X-Receipt-Operation-Id");
        const events = report.events.filter((event: { operationId?: string; scope: string }) => event.operationId === operationId && event.scope === "online-submit");
        expect(events.map((event: { event: string }) => event.event)).toEqual(["start", "awaiting"]);
        expect(events[0].traceId).toBe(events[1].traceId);
        const step = report.events.find((event: { operationId?: string; scope: string; event: string }) => event.operationId === operationId && event.scope === "span" && event.event === "receipt.online-submit");
        expect(step).toMatchObject({ traceId: events[0].traceId, spanId: events[1].spanId, parentSpanId: events[0].spanId, durationMs: expect.any(Number) });
        expect(JSON.stringify(events)).not.toContain(job.billNo);
      }
      // 自动递交请求只返回草稿单号、没有提交成功回执时，不得显示为正常待确认。
      const autoStart = await post(two.url, "/api/online-submit", { lineId: "same-line", plan: { autoSubmit: "true" } });
      expect(autoStart.status).toBe(200);
      const autoId = (await autoStart.json()).jobId;
      let autoJob: { state?: string; billNo?: string; error?: string } = {};
      for (let attempt = 0; attempt < 500; attempt++) {
        autoJob = await (await fetch(`${two.url}/api/online-submit-status?jobId=${autoId}`)).json();
        if (autoJob.state !== "running") break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(autoJob).toMatchObject({ state: "failed", billNo: "7654321", error: expect.stringContaining("自动提交未确认成功") });
      expect((await post(two.url, "/api/online-submit-decide", { jobId: ids[0], action: "confirm" })).status).toBe(400);
      expect((await post(one.url, "/api/online-submit-decide", { jobId: ids[0], action: "invalid" })).status).toBe(400);
      expect((await post(one.url, "/api/online-submit-decide", { jobId: ids[0], action: "confirm" })).status).toBe(200);
      let submitted: { state?: string } = {};
      for (let attempt = 0; attempt < 500; attempt++) {
        submitted = await (await fetch(`${one.url}/api/online-submit-status?jobId=${ids[0]}`)).json();
        if (submitted.state === "submitted" || submitted.state === "failed") break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(submitted.state).toBe("submitted");
      const submittedModel = JSON.parse(await readFile(path.join(roots[0], "data", "reimbursement-model.json"), "utf8"));
      expect(submittedModel.sets[0]).toMatchObject({ treasuryBillNo: "1234567", status: "submitted" });
      expect(JSON.parse(await readFile(path.join(roots[1], "data", "reimbursement-model.json"), "utf8")).sets[0].treasuryBillNo).toBeUndefined();
      expect(await readFile(path.join(roots[0], "spawn-test"), "utf8")).toContain("user-a|submit-a");
      expect(await readFile(path.join(roots[1], "spawn-test"), "utf8")).toContain("user-b|submit-b");
      const cross = `${folder}/外部发票.pdf`;
      await symlink(path.join(roots[1], invoice), path.join(roots[0], cross));
      await writeFile(path.join(roots[0], "data", "receipt-meta.json"), JSON.stringify({ metadata: { [cross]: { classifiedRequirementId: "office-supplies-invoice" } } }));
      expect((await fetch(`${one.url}/api/online-submit-plan?lineId=same-line`)).status).toBe(400);
    } finally {
      if (previous === undefined) delete process.env.RECEIPT_PYTHON_BIN; else process.env.RECEIPT_PYTHON_BIN = previous;
      await Promise.all([one, two].map(({ server }) => closeTestServer(server)));
      await rm(base, { recursive: true, force: true });
    }
  }, 15_000);

  it.skipIf(process.platform === "win32")("预算与党费刷新子进程和任务状态绑定各自用户", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "receipt-workspace-school-jobs-"));
    const roots = [path.join(base, "a"), path.join(base, "b")];
    await Promise.all(roots.map(async (root) => {
      await mkdir(path.join(root, "data"), { recursive: true });
      await writeFile(path.join(root, "data", "receipt-lines.json"), JSON.stringify({ lines: [{ id: "same-line", elabBills: [{ billNo: "HC1234567", status: "draft", amountCny: 100, registeredVia: "manual" }] }] }));
    }));
    const fakePython = path.join(base, "fake-python");
    await writeFile(fakePython, '#!/bin/sh\ncase "$*" in\n  *poll_daily.py*) printf "%s|%s" "$RECEIPT_WORKSPACE_PROFILE_ID" "$RECEIPT_WORKSPACE_CREDENTIAL_NAMESPACE" > "$RECEIPT_DATA_ROOT/poll-test"; printf \'{"changedBills":0}\';;\n  *sync_elab_hc_status.py*) printf "%s|%s" "$RECEIPT_WORKSPACE_PROFILE_ID" "$RECEIPT_WORKSPACE_CREDENTIAL_NAMESPACE" > "$RECEIPT_DATA_ROOT/sync-test"; printf \'{"HC1234567":{"status":"审核中","total":"100"}}\\n\';;\n  *) printf "%s|%s|%s" "$RECEIPT_WORKSPACE_PROFILE_ID" "$RECEIPT_WORKSPACE_CREDENTIAL_NAMESPACE" "$RECEIPT_DATA_ROOT";;\nesac\n');
    await chmod(fakePython, 0o700);
    const previous = process.env.RECEIPT_PYTHON_BIN;
    process.env.RECEIPT_PYTHON_BIN = fakePython;
    const interval = globalThis.setInterval;
    const callbacks: Array<() => void> = [];
    const intervalSpy = vi.spyOn(globalThis, "setInterval").mockImplementation(((handler: () => void, delay?: number, ...args: unknown[]) => {
      if (delay === 600_000) callbacks.push(handler);
      return interval(handler, delay, ...args);
    }) as typeof setInterval);
    const [one, two] = await Promise.all([serve(roots[0], "user-a", "jobs-a"), serve(roots[1], "user-b", "jobs-b")]);
    try {
      const start = (url: string, type: "budgets" | "df") => fetch(`${url}/api/${type}-refresh`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(type === "df" ? { months: ["2020-01"] } : {}) });
      const jobs = await Promise.all([start(one.url, "budgets"), start(two.url, "budgets"), start(one.url, "df"), start(two.url, "df")]);
      expect(jobs.map((response) => response.status)).toEqual([202, 202, 202, 202]);
      const ids = await Promise.all(jobs.map(async (response) => (await response.json()).jobId as string));
      expect(new Set(ids).size).toBe(4);
      expect((await fetch(`${two.url}/api/budgets-refresh-status?jobId=${ids[0]}`)).status).toBe(404);
      expect((await fetch(`${one.url}/api/df-refresh-status?jobId=${ids[3]}`)).status).toBe(404);
      for (let index = 0; index < ids.length; index++) {
        const endpoint = index < 2 ? "budgets" : "df";
        const user = index % 2;
        let job: { state?: string; log?: string } = {};
        for (let attempt = 0; attempt < 500; attempt++) {
          job = await (await fetch(`${user ? two.url : one.url}/api/${endpoint}-refresh-status?jobId=${ids[index]}`)).json();
          if (job.state !== "running") break;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(job.state).toBe("completed");
        expect(job.log).toBe(`${user ? "user-b|jobs-b" : "user-a|jobs-a"}|${roots[user]}`);
      }
      const polls = await Promise.all([one, two].map(({ url }) => fetch(`${url}/api/treasury-poll`, { method: "POST" })));
      expect(polls.map((response) => response.status)).toEqual([200, 200]);
      const pollReports = await Promise.all([one, two].map(({ url }) => fetch(`${url}/api/diagnostics`).then((response) => response.json())));
      for (let i = 0; i < polls.length; i++) {
        const operationId = polls[i].headers.get("X-Receipt-Operation-Id");
        const events = pollReports[i].events.filter((event: { operationId?: string; scope: string }) => event.operationId === operationId && event.scope === "treasury");
        expect(events.map((event: { event: string }) => event.event)).toEqual(["poll.start", "poll.done"]);
        expect(events[0].traceId).toBe(events[1].traceId);
        const span = pollReports[i].events.find((event: { operationId?: string; scope: string; event: string }) => event.operationId === operationId && event.scope === "span" && event.event === "receipt.treasury.poll");
        expect(span?.traceId).toBe(events[0].traceId);
        expect(span?.spanId).toBe(events[1].spanId);
        expect(span?.parentSpanId).toBe(events[0].spanId);
        expect(JSON.stringify(events)).not.toContain(roots[i]);
      }
      expect(await readFile(path.join(roots[0], "poll-test"), "utf8")).toBe("user-a|jobs-a");
      expect(await readFile(path.join(roots[1], "poll-test"), "utf8")).toBe("user-b|jobs-b");
      const sync = await fetch(`${one.url}/api/elab-hc-sync`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lineId: "same-line" }) });
      expect(sync.status).toBe(200);
      expect(await readFile(path.join(roots[0], "sync-test"), "utf8")).toBe("user-a|jobs-a");
      const firstLines = JSON.parse(await readFile(path.join(roots[0], "data", "receipt-lines.json"), "utf8"));
      const secondLines = JSON.parse(await readFile(path.join(roots[1], "data", "receipt-lines.json"), "utf8"));
      expect(firstLines.lines[0].elabBills[0].status).toBe("submitted");
      expect(secondLines.lines[0].elabBills[0].status).toBe("draft");
      expect(callbacks).toHaveLength(2);
      callbacks[1]();
      let automatic = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        try {
          const status = JSON.parse(await readFile(path.join(roots[1], "data", "receipt-lines.json"), "utf8"));
          automatic = status.lines[0].elabBills[0].status === "submitted" && (await readFile(path.join(roots[1], "sync-test"), "utf8")) === "user-b|jobs-b";
        } catch { /* 后台任务尚未完成 */ }
        if (automatic) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(automatic).toBe(true);
    } finally {
      intervalSpy.mockRestore();
      if (previous === undefined) delete process.env.RECEIPT_PYTHON_BIN; else process.env.RECEIPT_PYTHON_BIN = previous;
      await Promise.all([one, two].map(({ server }) => closeTestServer(server)));
      await rm(base, { recursive: true, force: true });
    }
  }, 15_000);

  it("AI 问答和费用清单检索引用只使用当前工作空间", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "receipt-workspace-evidence-"));
    const roots = [path.join(base, "a"), path.join(base, "b")];
    const active = "01_报销材料/10_办理中/2026_当前";
    const history = "01_报销材料/90_已归档/2026_历史";
    const source = `${history}/ChatGPT_费用清单.png`;
    await Promise.all(roots.map(async (root, index) => {
      await Promise.all(["data", active, history].map((directory) => mkdir(path.join(root, directory), { recursive: true })));
      await writeFile(path.join(root, source), `fixture-${index}`);
      await writeFile(path.join(root, "data", "receipt-lines.json"), JSON.stringify({ lines: [{ id: "current", folder: active, title: `user-${index}` }] }));
      await writeFile(path.join(root, "data", "reimbursement-model.json"), JSON.stringify({ sets: [{ id: "current", folder: active, title: `user-${index}` }, { id: "history", folder: history }], expenses: [], evidence: [{ path: source, typeId: "fee-schedule", workflowNodeId: "chatgpt-fee-schedule" }], links: [] }));
    }));
    const [one, two] = await Promise.all([serve(roots[0], "user-a", "evidence-a"), serve(roots[1], "user-b", "evidence-b")]);
    const received: Array<{ authorization: string; body: string }> = [];
    const ai = createServer((request, response) => {
      let body = "";
      request.on("data", (part: Buffer) => { body += part.toString(); });
      request.on("end", () => {
        received.push({ authorization: request.headers.authorization ?? "", body });
        response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ choices: [{ message: { content: "测试回答" } }] }));
      });
    });
    await new Promise<void>((resolve) => ai.listen(0, "127.0.0.1", resolve));
    const address = ai.address();
    if (!address || typeof address === "string") throw new Error("test AI unavailable");
    const post = (url: string, endpoint: string, body: unknown) => fetch(`${url}${endpoint}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    try {
      await Promise.all([one, two].flatMap(({ url }, index) => [
        post(url, "/api/ai-settings", { backend: "api", model: "fixture-model", apiBaseUrl: `http://127.0.0.1:${address.port}/v1` }),
        post(url, "/api/ai-api-key", { apiKey: `evidence-key-${index}` }),
      ]));
      expect((await Promise.all([one, two].map(({ url }) => post(url, "/api/ask-ai", { setId: "current", question: "测试", backend: "api" })))).map((r) => r.status)).toEqual([200, 200]);
      for (const index of [0, 1]) {
        const request = received.find((item) => item.authorization === `Bearer evidence-key-${index}`);
        expect(request?.body).toContain(`user-${index}`);
        expect(request?.body).not.toContain(`user-${1 - index}`);
      }
      expect((await post(one.url, "/api/ask-ai", { setId: "current", question: "测试", backend: "codex" })).status).toBe(500);
      const found = await post(one.url, "/api/evidence-search", { lineId: "current", nodeId: "chatgpt-fee-schedule" });
      expect((await found.json()).candidates.map((item: { path: string }) => item.path)).toEqual([source]);
      if (process.platform !== "win32") {
        const linked = await post(one.url, "/api/evidence-link", { lineId: "current", nodeId: "chatgpt-fee-schedule", sourcePath: source });
        expect(linked.status).toBe(200);
        const linkedPath = (await linked.json()).path as string;
        expect(linkedPath.startsWith(`${active}/`)).toBe(true);
        expect(await readFile(path.join(roots[0], linkedPath), "utf8")).toBe("fixture-0");
        expect(await readFile(path.join(roots[1], source), "utf8")).toBe("fixture-1");
        const cross = `${history}/跨空间费用清单.png`;
        await symlink(path.join(roots[1], source), path.join(roots[0], cross));
        expect((await post(one.url, "/api/evidence-link", { lineId: "current", nodeId: "chatgpt-fee-schedule", sourcePath: cross })).status).toBe(403);
      }
    } finally {
      await Promise.all([one.server, two.server, ai].map((server) => closeTestServer(server)));
      await rm(base, { recursive: true, force: true });
    }
  });

  it("归档和还原只移动当前空间，拒绝指向其他空间的源目录和目标目录", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "receipt-workspace-move-"));
    const a = path.join(base, "a"), b = path.join(base, "b");
    const folder = "01_报销材料/10_办理中/2026_测试";
    await Promise.all([a, b].map(async (root, index) => {
      await mkdir(path.join(root, folder), { recursive: true });
      await mkdir(path.join(root, "data"), { recursive: true });
      await writeFile(path.join(root, folder, "file.txt"), `owner-${index}`);
    }));
    const one = await serve(a, "user-a", "move-a");
    const two = await serve(b, "user-b", "move-b");
    const move = (url: string, source: string, destination: string) => fetch(`${url}/api/move-line?folder=${encodeURIComponent(source)}&destination=${destination}`, { method: "POST" });
    try {
      const template = path.join(base, "fixture.docx");
      await writeFile(template, "template fixture");
      const aDraft = await workspaceTemplateCopy(a, "move-a", folder, template, "draft.docx");
      const bDraft = await workspaceTemplateCopy(b, "move-b", folder, template, "draft.docx");
      if (process.platform !== "win32") {
        await symlink(path.join(b, folder), path.join(a, "01_报销材料/10_办理中/2026_跨空间"));
        const denied = await move(one.url, "01_报销材料/10_办理中/2026_跨空间", "archived");
        expect(denied.status).toBe(403);
        const deniedId = denied.headers.get("X-Receipt-Operation-Id");
        const deniedEvents = (await (await fetch(`${one.url}/api/diagnostics`)).json()).events.filter((event: { operationId?: string }) => event.operationId === deniedId);
        expect(deniedEvents.some((event: { event: string }) => event.event === "archive-failed")).toBe(true);
        expect(deniedEvents.some((event: { event: string }) => event.event === "archive")).toBe(false);
        await symlink(path.join(b, "01_报销材料/10_办理中"), path.join(a, "01_报销材料/90_已归档"));
        expect((await move(one.url, folder, "archived")).status).toBe(403);
        await rm(path.join(a, "01_报销材料/90_已归档"));
      }
      const archived = await move(one.url, folder, "archived");
      expect(archived.status).toBe(200);
      await expect(readFile(aDraft)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(bDraft, "utf8")).toBe("template fixture");
      const archivePath = (await archived.json()).folder as string;
      expect(await readFile(path.join(a, archivePath, "file.txt"), "utf8")).toBe("owner-0");
      expect(await readFile(path.join(b, folder, "file.txt"), "utf8")).toBe("owner-1");
      const restored = await move(one.url, archivePath, "restore");
      expect(restored.status).toBe(200);
      expect(await readFile(path.join(a, (await restored.json()).folder, "file.txt"), "utf8")).toBe("owner-0");
      expect(await readFile(path.join(b, folder, "file.txt"), "utf8")).toBe("owner-1");
    } finally {
      await Promise.all([removeWorkspaceTemplates(a, "move-a", folder), removeWorkspaceTemplates(b, "move-b", folder)]);
      await Promise.all([one, two].map(({ server }) => closeTestServer(server)));
      await rm(base, { recursive: true, force: true });
    }
  });

  it("用户资料只返回和更新当前用户，并保留旧库中的其他记录", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "receipt-profiles-"));
    const directory = path.join(base, ".guanzizai", "user-profiles");
    await mkdir(directory, { recursive: true });
    const file = path.join(directory, "profiles.json");
    const other = { id: "user-b", profile: { chineseName: "其他用户" } };
    await writeFile(file, JSON.stringify([{ id: "user-a", profile: { chineseName: "原用户" } }, other]));
    const one = await serve(base, "user-a", "profile-scope-a");
    const post = (profiles: unknown) => fetch(`${one.url}/api/user-profiles`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profiles }) });
    try {
      expect((await (await fetch(`${one.url}/api/user-profiles`)).json()).profiles.map((p: { id: string }) => p.id)).toEqual(["user-a"]);
      expect((await post([other])).status).toBe(403);
      expect((await post([{ id: "user-a" }, other])).status).toBe(403);
      expect((await post([{ id: "user-a", profile: { chineseName: "更新用户" } }])).status).toBe(200);
      const saved = JSON.parse(await readFile(file, "utf8"));
      expect(saved.find((p: { id: string }) => p.id === "user-b").profile.chineseName).toBe("其他用户");
      expect(saved.find((p: { id: string }) => p.id === "user-a").profile.chineseName).toBe("更新用户");
      expect((await fetch(`${one.url}/api/membership-document?profileId=user-b&filename=test.pdf`, { method: "POST", body: "fake" })).status).toBe(403);
      await writeFile(file, "{broken json");
      expect((await post([{ id: "user-a", profile: {} }])).status).toBe(400);
      expect(await readFile(file, "utf8")).toBe("{broken json");
    } finally {
      await closeTestServer(one.server);
      await rm(base, { recursive: true, force: true });
    }
  });

  it("并发读取和写入分别落入对应工作空间，未审查接口拒绝访问", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "receipt-workspaces-api-"));
    const a = path.join(base, "a"), b = path.join(base, "b");
    await Promise.all([a, b].map((root) => mkdir(path.join(root, "data"), { recursive: true })));
    await Promise.all([a, b].flatMap((root, index) => [
      writeFile(path.join(root, "data", "receipt-lines.json"), JSON.stringify({ lines: [{ id: `user-${index}`, title: `User ${index}` }] })),
      writeFile(path.join(root, "data", "reimbursement-model.json"), JSON.stringify({ sets: [], marker: `model-${index}` })),
    ]));
    const [one, two] = await Promise.all([serve(a, "user-a", "scope-a"), serve(b, "user-b", "scope-b")]);
    try {
      const meta = (marker: string) => ({ metadata: { [`${marker}.pdf`]: { note: marker } } });
      const put = (url: string, value: unknown) => fetch(`${url}/api/receipt-meta`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) });
      const responses = await Promise.all([put(one.url, meta("one")), put(two.url, meta("two"))]);
      expect(responses.map((response) => response.status)).toEqual([200, 200]);
      const [oneMeta, twoMeta, oneLines, twoLines, oneModel, twoModel] = await Promise.all([
        fetch(`${one.url}/api/receipt-meta`).then((r) => r.json()), fetch(`${two.url}/api/receipt-meta`).then((r) => r.json()),
        fetch(`${one.url}/api/receipt-lines`).then((r) => r.json()), fetch(`${two.url}/api/receipt-lines`).then((r) => r.json()),
        fetch(`${one.url}/api/model-state`).then((r) => r.json()), fetch(`${two.url}/api/model-state`).then((r) => r.json()),
      ]);
      expect(oneMeta).toEqual(meta("one"));
      expect(twoMeta).toEqual(meta("two"));
      expect(oneLines.lines[0].id).toBe("user-0");
      expect(twoLines.lines[0].id).toBe("user-1");
      expect(oneModel.model.marker).toBe("model-0");
      expect(twoModel.model.marker).toBe("model-1");
      const putJson = (url: string, endpoint: string, value: unknown) => fetch(`${url}${endpoint}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) });
      await Promise.all([a, b].map(async (root, index) => {
        const directory = path.join(root, "data", "budgets");
        await mkdir(directory, { recursive: true });
        await writeFile(path.join(directory, "project.json"), JSON.stringify({ marker: `budget-${index}` }));
      }));
      expect((await (await fetch(`${one.url}/api/budgets`)).json()).budgets[0].marker).toBe("budget-0");
      expect((await (await fetch(`${two.url}/api/budgets`)).json()).budgets[0].marker).toBe("budget-1");
      expect((await Promise.all([
        putJson(one.url, "/api/df/month", { year: 2026, month: 1, values: { salary: 100 } }),
        putJson(two.url, "/api/df/month", { year: 2026, month: 1, values: { salary: 200 } }),
      ])).map((response) => response.status)).toEqual([200, 200]);
      expect((await (await fetch(`${one.url}/api/df`)).json()).years["2026"]["1"].salary).toBe(100);
      expect((await (await fetch(`${two.url}/api/df`)).json()).years["2026"]["1"].salary).toBe(200);
      const updates = await Promise.all([
        putJson(one.url, "/api/receipt-lines", { lines: [{ id: "user-0", title: "Changed 0" }] }),
        putJson(two.url, "/api/receipt-lines", { lines: [{ id: "user-1", title: "Changed 1" }] }),
        putJson(one.url, "/api/model-state", { sets: [], evidence: [], expenses: [], links: [], marker: "new-model-0" }),
        putJson(two.url, "/api/model-state", { sets: [], evidence: [], expenses: [], links: [], marker: "new-model-1" }),
      ]);
      expect(updates.map((response) => response.status)).toEqual([200, 200, 200, 200]);
      expect((await (await fetch(`${one.url}/api/receipt-lines`)).json()).lines[0].title).toBe("Changed 0");
      expect((await (await fetch(`${two.url}/api/receipt-lines`)).json()).lines[0].title).toBe("Changed 1");
      expect((await (await fetch(`${one.url}/api/model-state`)).json()).model.marker).toBe("new-model-0");
      expect((await (await fetch(`${two.url}/api/model-state`)).json()).model.marker).toBe("new-model-1");
      expect(JSON.parse(await readFile(path.join(a, "data", "receipt-meta.json"), "utf8"))).toEqual(meta("one"));
      const settings = (profileId: string, approver: string) => ({ profileId, settings: { presetId: "general", delivery: { campus: "普陀校区", approver, printByFinance: false } } });
      const settingsWrites = await Promise.all([
        putJson(one.url, "/api/settings", settings("user-a", "approver-a")),
        putJson(two.url, "/api/settings", settings("user-b", "approver-b")),
      ]);
      expect(settingsWrites.map((response) => response.status)).toEqual([200, 200]);
      expect((await (await fetch(`${one.url}/api/settings?profileId=user-a`)).json()).settings.delivery.approver).toBe("approver-a");
      expect((await (await fetch(`${two.url}/api/settings?profileId=user-b`)).json()).settings.delivery.approver).toBe("approver-b");
      expect((await fetch(`${one.url}/api/settings?profileId=user-b`)).status).toBe(403);
      expect((await putJson(one.url, "/api/settings", settings("user-b", "cross-user"))).status).toBe(403);
      const postJson = (url: string, endpoint: string, value: unknown) => fetch(`${url}${endpoint}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) });
      expect((await postJson(one.url, "/api/df/confirm-quarter", { quarter: "2026-Q1" })).status).toBe(200);
      expect((await putJson(one.url, "/api/df/settings", { enabled: false })).status).toBe(200);
      expect((await (await fetch(`${one.url}/api/df`)).json()).settings.confirmedQuarters["2026-Q1"]).toBeTruthy();
      expect((await (await fetch(`${two.url}/api/df`)).json()).settings.confirmedQuarters["2026-Q1"]).toBeUndefined();
      await Promise.all([
        postJson(one.url, "/api/ai-settings", { backend: "api", model: "model-a" }),
        postJson(two.url, "/api/ai-settings", { backend: "api", model: "model-b" }),
        postJson(one.url, "/api/ai-api-key", { apiKey: "synthetic-a" }),
        postJson(two.url, "/api/ai-api-key", { apiKey: "synthetic-b" }),
        postJson(one.url, "/api/user-credentials?profileId=user-a", { schoolSsoAccount: "fixture-a", schoolSsoPassword: "synthetic-password-a" }),
        postJson(two.url, "/api/user-credentials?profileId=user-b", { schoolSsoAccount: "fixture-b", schoolSsoPassword: "synthetic-password-b" }),
      ]).then((responses) => expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200, 200, 200]));
      expect((await (await fetch(`${one.url}/api/ai-settings`)).json()).settings.model).toBe("model-a");
      expect((await (await fetch(`${two.url}/api/ai-settings`)).json()).settings.model).toBe("model-b");
      const keys = [...secretValues.entries()];
      expect(keys.find(([, value]) => value === "synthetic-a")?.[0]).not.toBe(keys.find(([, value]) => value === "synthetic-b")?.[0]);
      expect(keys.find(([, value]) => value.includes("synthetic-password-a"))?.[0]).not.toBe(keys.find(([, value]) => value.includes("synthetic-password-b"))?.[0]);
      expect((await (await fetch(`${one.url}/api/user-credential-status?profileId=user-a`)).json()).schoolSsoConfigured).toBe(true);
      expect((await Promise.all([
        postJson(one.url, "/api/user-profiles", { profiles: [{ id: "user-a", profile: { schoolSsoAccount: "fixture-a", chineseName: "用户甲" } }] }),
        postJson(two.url, "/api/user-profiles", { profiles: [{ id: "user-b", profile: { schoolSsoAccount: "fixture-b", chineseName: "用户乙" } }] }),
      ])).map((response) => response.status)).toEqual([200, 200]);
      await Promise.all([one, two].map(({ url }) => putJson(url, "/api/labor/settings", { enabled: false })));
      await Promise.all([one, two].map(({ url }, index) => putJson(url, "/api/labor/roster", { members: [{ id: "student", name: `学生${index}`, amount: 100 }] })));
      const [laborA, laborB] = await Promise.all([one, two].map(({ url }) => fetch(`${url}/api/labor`).then((response) => response.json())));
      expect([laborA.settings.ownerName, laborB.settings.ownerName]).toEqual(["用户甲", "用户乙"]);
      expect([laborA.members[0].name, laborB.members[0].name]).toEqual(["学生0", "学生1"]);
      await Promise.all([a, b].map(async (root, index) => {
        const directory = path.join(root, ".guanzizai", "logs");
        await mkdir(directory, { recursive: true });
        await writeFile(path.join(directory, "server.jsonl"), `user-log-${index}\n`);
      }));
      const [logA, logB] = await Promise.all([one, two].map(({ url }) => fetch(`${url}/api/log-history?source=legacy`).then((response) => response.json())));
      expect(logA.entries).toEqual(["user-log-0"]);
      expect(logB.entries).toEqual(["user-log-1"]);
      const sessionDir = path.join(a, ".guanzizai", "user-profiles", "user-a", "school", createHash("sha256").update("fixture-a").digest("hex"));
      await mkdir(sessionDir, { recursive: true });
      await writeFile(path.join(sessionDir, "treasury.json"), "{}");
      expect((await (await fetch(`${one.url}/api/treasury-status`)).json()).state).toBe("ready");
      expect((await (await fetch(`${two.url}/api/treasury-status`)).json()).state).toBe("stale");
      expect((await fetch(`${one.url}/api/user-credential-status?profileId=user-b`)).status).toBe(403);
      expect((await postJson(one.url, "/api/user-credentials?profileId=user-b", { schoolSsoPassword: "bad" })).status).toBe(403);
      const signature = Buffer.from("synthetic-png");
      expect((await fetch(`${one.url}/api/user-signature?profileId=user-a`, { method: "POST", headers: { "Content-Type": "image/png" }, body: signature })).status).toBe(201);
      expect((await fetch(`${two.url}/api/user-signature?profileId=user-a`)).status).toBe(403);
      expect((await fetch(`${two.url}/api/user-signature?profileId=user-b`)).status).toBe(404);
      if (process.platform !== "win32") {
        expect((await fetch(`${two.url}/api/user-signature?profileId=user-b`, { method: "POST", headers: { "Content-Type": "image/png" }, body: Buffer.from("other-signature") })).status).toBe(201);
        const firstSignature = path.join(a, ".guanzizai/user-profiles/user-a/signature.png");
        const secondSignature = path.join(b, ".guanzizai/user-profiles/user-b/signature.png");
        await rm(firstSignature);
        await symlink(secondSignature, firstSignature);
        expect((await fetch(`${one.url}/api/user-signature?profileId=user-a`)).status).toBe(403);
        expect((await fetch(`${one.url}/api/user-signature?profileId=user-a`, { method: "POST", headers: { "Content-Type": "image/png" }, body: signature })).status).toBe(403);
        expect(await readFile(secondSignature, "utf8")).toBe("other-signature");
      }
      expect((await postJson(one.url, "/api/verify-school-sso?profileId=user-b", { schoolSsoAccount: "fixture-b" })).status).toBe(403);
      const verify = await postJson(one.url, "/api/verify-school-sso?profileId=user-a", { schoolSsoAccount: "fixture-a" });
      expect(verify.status).toBe(200);
      expect((await verify.json()).validation.state).toBe("requires_interaction");
      expect((await (await fetch(`${two.url}/api/browser-runtime`)).json()).source).toBe("none");
      const invalidFolder = await fetch(`${one.url}/api/import?folder=${encodeURIComponent("../b/01_报销材料")}&filename=escape.txt`, { method: "POST", body: "blocked" });
      expect(invalidFolder.status).toBe(403);
      const folder = "01_报销材料/10_办理中/虚构票据集";
      const importUrl = (baseUrl: string) => `${baseUrl}/api/import?folder=${encodeURIComponent(folder)}&filename=receipt.txt`;
      const uploads = await Promise.all(["owner one", "owner two"].map((body, index) => fetch(importUrl(index ? two.url : one.url), { method: "POST", body })));
      expect(uploads.map((response) => response.status)).toEqual([201, 201]);
      const [firstFile, secondFile] = await Promise.all(uploads.map((response) => response.json()));
      expect(firstFile.path).toBe(secondFile.path);
      const materialUrl = (baseUrl: string, filePath: string) => `${baseUrl}/materials/${filePath.split("/").map(encodeURIComponent).join("/")}`;
      expect(await (await fetch(materialUrl(one.url, firstFile.path))).text()).toBe("owner one");
      expect(await (await fetch(materialUrl(two.url, secondFile.path))).text()).toBe("owner two");
      const zip = await postJson(one.url, "/api/download-selected", { paths: [firstFile.path] });
      expect(zip.status).toBe(200);
      expect(Buffer.from(await zip.arrayBuffer()).subarray(0, 2).toString("ascii")).toBe("PK");
      const incompleteZip = await postJson(one.url, "/api/download-selected", { paths: [firstFile.path, `${folder}/missing.txt`] });
      expect(incompleteZip.status).not.toBe(200);
      expect((await incompleteZip.json()).error).toContain("missing.txt");
      const [firstList, secondList] = await Promise.all([one, two].map(({ url }) => fetch(`${url}/api/materials`).then((response) => response.json())));
      expect(firstList).toHaveLength(1);
      expect(secondList).toHaveLength(1);
      if (process.platform !== "win32") {
        const firstFolder = path.join(a, folder);
        await symlink(path.join(b, folder, "receipt.txt"), path.join(firstFolder, "external.txt"));
        await symlink(path.join(b, folder, "receipt.txt"), path.join(firstFolder, "external.pdf"));
        await symlink(path.join(b, folder), path.join(firstFolder, "external-dir"));
        await symlink(path.join(b, folder, "missing.txt"), path.join(firstFolder, "dangling.txt"));
        expect((await fetch(materialUrl(one.url, `${folder}/external.txt`))).status).toBe(403);
        expect((await fetch(materialUrl(one.url, `${folder}/dangling.txt`))).status).toBe(403);
        for (const endpoint of ["delete-material", "reveal"]) {
          expect((await fetch(`${one.url}/api/${endpoint}?path=${encodeURIComponent(`${folder}/external.txt`)}`, { method: "POST" })).status).toBe(403);
        }
        expect((await postJson(one.url, "/api/material-download", { path: `${folder}/external.txt` })).status).toBe(403);
        expect((await postJson(one.url, "/api/download-selected", { paths: [`${folder}/external.txt`] })).status).toBe(403);
        expect((await postJson(one.url, "/api/print", { paths: [`${folder}/external.txt`] })).status).toBe(403);
        expect((await fetch(`${one.url}/api/preview?path=${encodeURIComponent(`${folder}/external.pdf`)}`)).status).toBe(403);
        expect(await readFile(path.join(b, folder, "receipt.txt"), "utf8")).toBe("owner two");
        expect((await (await fetch(`${one.url}/api/materials`)).json())).toHaveLength(1);
        const escape = await fetch(`${one.url}/api/import?folder=${encodeURIComponent(`${folder}/external-dir`)}&filename=escape.txt`, { method: "POST", body: "blocked" });
        expect(escape.status).toBe(403);
        const linkedPath = `${folder}/external.txt`;
        expect((await postJson(one.url, "/api/manual-classification", { folder, paths: [linkedPath], requirementId: "hotel-payment" })).status).toBe(400);
        expect((await postJson(one.url, "/api/auto-classify", { folder, paths: [linkedPath], requirements: [{ id: "hotel-payment", label: "住宿支付凭证", hint: "支付" }], backend: "off" })).status).toBe(500);
        await expect(readFile(path.join(b, folder, "escape.txt"))).rejects.toMatchObject({ code: "ENOENT" });
      }
      const authorized: string[] = [];
      const ai = createServer((request, response) => {
        authorized.push(request.headers.authorization ?? "");
        request.resume();
        response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify([{ path: "材料-1", requirementId: "hotel-payment", issuer: "Fixture" }]) } }] }));
      });
      await new Promise<void>((resolve) => ai.listen(0, "127.0.0.1", resolve));
      try {
        const address = ai.address();
        if (!address || typeof address === "string") throw new Error("test AI unavailable");
        const apiBaseUrl = `http://127.0.0.1:${address.port}/v1`;
        await Promise.all([one, two].map(({ url }, index) => postJson(url, "/api/ai-settings", { backend: "api", model: `model-${index}`, apiBaseUrl })));
        const classify = (filePath: string, background = false) => ({ folder, paths: [filePath], requirements: [{ id: "hotel-payment", label: "住宿支付凭证", hint: "住宿支付凭证" }], preferredRequirementId: "hotel-payment", backend: "api", background });
        const [firstResult, secondStart] = await Promise.all([
          postJson(one.url, "/api/auto-classify", classify(firstFile.path)),
          postJson(two.url, "/api/auto-classify", classify(secondFile.path, true)),
        ]);
        expect(firstResult.status).toBe(200);
        expect(secondStart.status).toBe(202);
        const jobId = (await secondStart.json()).jobId as string;
        expect((await fetch(`${one.url}/api/auto-classify-status?jobId=${encodeURIComponent(jobId)}`)).status).toBe(404);
        let secondJob: { state?: string; assignments?: Array<{ path: string }> } = {};
        for (let attempt = 0; attempt < 100; attempt++) {
          secondJob = await (await fetch(`${two.url}/api/auto-classify-status?jobId=${encodeURIComponent(jobId)}`)).json();
          if (secondJob.state !== "running") break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(secondJob.state).toBe("completed");
        const firstAssignment = (await firstResult.json()).assignments[0];
        expect(firstAssignment.requirementId).toBe("hotel-payment");
        expect(secondJob.assignments?.[0].path).toBe(firstAssignment.path);
        expect(authorized.sort()).toEqual(["Bearer synthetic-a", "Bearer synthetic-b"]);
        const reports = await Promise.all([one, two].map(({ url }) => fetch(`${url}/api/diagnostics`).then((response) => response.json())));
        const firstId = firstResult.headers.get("X-Receipt-Operation-Id");
        const secondId = secondStart.headers.get("X-Receipt-Operation-Id");
        for (const [report, id, otherId] of [[reports[0], firstId, secondId], [reports[1], secondId, firstId]] as const) {
          const events = report.events.filter((event: { operationId?: string }) => event.operationId === id);
          const start = events.find((event: { event: string }) => event.event === "started");
          const aiEvent = events.find((event: { event: string }) => event.event === "ai-completed");
          const done = events.find((event: { event: string }) => event.event === "completed");
          const aiSpan = events.find((event: { scope: string; event: string }) => event.scope === "span" && event.event === "receipt.classification.ai");
          const classifySpan = events.find((event: { scope: string; event: string }) => event.scope === "span" && event.event === "receipt.classification");
          expect(start?.inputCount).toBe(1);
          expect(done?.processedCount).toBe(1);
          expect(aiEvent?.traceId).toBe(start?.traceId);
          expect(done?.traceId).toBe(start?.traceId);
          expect(aiEvent?.spanId).not.toBe(start?.spanId);
          expect(aiEvent?.parentSpanId).toBe(start?.spanId);
          expect(aiSpan?.spanId).toBe(aiEvent?.spanId);
          expect(aiSpan?.parentSpanId).toBe(start?.spanId);
          expect(classifySpan?.spanId).toBe(start?.spanId);
          expect(aiSpan?.durationMs).toBeGreaterThanOrEqual(0);
          expect(JSON.stringify(report)).not.toContain("synthetic-a");
          expect(JSON.stringify(report)).not.toContain("synthetic-b");
          expect(report.events.some((event: { operationId?: string }) => event.operationId === otherId)).toBe(false);
        }
        expect(await readFile(path.join(a, firstAssignment.path), "utf8")).toBe("owner one");
        expect(await readFile(path.join(b, secondJob.assignments![0].path), "utf8")).toBe("owner two");
      } finally { await new Promise<void>((resolve, reject) => ai.close((error) => error ? reject(error) : resolve())); }
      const deleteTarget = await (await fetch(`${one.url}/api/import?folder=${encodeURIComponent(folder)}&filename=delete.txt`, { method: "POST", body: "delete me" })).json();
      expect((await fetch(`${one.url}/api/delete-material?path=${encodeURIComponent(deleteTarget.path)}`, { method: "POST" })).status).toBe(200);
      await expect(readFile(path.join(a, deleteTarget.path))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await Promise.all([one, two].map(({ server }) => closeTestServer(server)));
      await rm(base, { recursive: true, force: true });
    }
  }, 30_000);
});
