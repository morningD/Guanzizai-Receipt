import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { appendFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";

const bundle = process.argv[2] ? path.resolve(process.argv[2]) : null;
const windows = process.platform === "win32";
const managementFile = bundle && path.join(bundle, "data-library-settings.json");
if (managementFile) await assert.rejects(readFile(managementFile), { code: "ENOENT" }, "请使用新解压的候选包进行冒烟");
const dataRoot = await mkdtemp(path.join(tmpdir(), "票据簿 临时测试-"));
let child;
let recoveryWorkspace;

async function start() {
  const command = !bundle ? process.execPath : windows ? "cmd.exe" : path.join(bundle, "Start-Receipt-Desk.command");
  const args = !bundle ? ["dist/server/standalone.js", "--no-browser"]
    : windows ? ["/d", "/c", "Start-Receipt-Desk.cmd", "--no-browser"] : ["--no-browser"];
  const env = { ...process.env, RECEIPT_DATA_ROOT: dataRoot };
  if (bundle) delete env.RECEIPT_PYTHON_BIN;
  const processHandle = spawn(command, args, {
    ...(bundle ? { cwd: bundle } : {}),
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  child = processHandle;
  let output = "";
  const entry = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("票据簿启动超时")), 15_000);
    processHandle.once("error", (error) => { clearTimeout(timeout); reject(error); });
    processHandle.once("exit", (code, signal) => { clearTimeout(timeout); reject(new Error(`服务退出：${code ?? signal}`)); });
    processHandle.stdout.on("data", (chunk) => {
      output += chunk.toString();
      const url = output.match(/http:\/\/127\.0\.0\.1:\d+\/start\?session=[a-f0-9]{64}/);
      if (!url) return;
      clearTimeout(timeout);
      resolve(new URL(url[0]));
    });
  });
  const start = await fetch(entry, { redirect: "manual" });
  assert.equal(start.status, 303);
  const cookie = start.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const request = (url, options = {}) => fetch(new URL(url, entry), {
    ...options,
    headers: { Cookie: cookie, ...options.headers },
  });
  return { entry, origin: entry.origin, request };
}

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  if (bundle && windows) {
    const killTree = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    const [code] = await once(killTree, "exit");
    if (code !== 0 && child.exitCode === null) throw new Error("无法停止 Windows 测试服务");
  } else child.kill();
  await exited;
}

try {
  const first = await start();
  await mkdir(path.join(dataRoot, ".guanzizai", "logs"), { recursive: true });
  await writeFile(path.join(dataRoot, ".guanzizai", "logs", "server.jsonl"), "synthetic-old-private-log\n");
  if (bundle) {
    assert.equal((await fetch(first.origin + "/api/data-library")).status, 401);
    assert.equal((await first.request("/api/data-library", { headers: { Origin: "http://example.com" } })).status, 403);
  }
  assert.equal((await fetch(first.origin + "/api/materials")).status, 401);
  assert.equal((await fetch(first.origin + "/api/diagnostics")).status, 401);
  assert.equal((await first.request("/api/materials", { headers: { Origin: "http://example.com" } })).status, 403);
  assert.equal((await first.request("/api/log-history-export?source=legacy")).status, 400);
  assert.equal((await first.request("/api/log-history?source=..%2Fserver.jsonl")).status, 400);
  const html = await first.request("/");
  assert.equal(html.status, 200);
  const page = await html.text();
  assert.match(page, /票据簿/);
  const mainScript = page.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  assert.ok(mainScript);
  assert.equal((await first.request(mainScript)).status, 200);
  assert.deepEqual(await (await first.request("/api/materials")).json(), []);
  assert.equal((await first.request("/api/receipt-lines")).status, 404);
  assert.equal((await first.request("/api/log-settings")).status, 404);
  const schoolRuntime = await (await first.request("/api/school-runtime")).json();
  assert.deepEqual(schoolRuntime.missingFiles, []);
  if (process.env.RECEIPT_REQUIRE_SCHOOL_RUNTIME === "1") {
    assert.equal(schoolRuntime.ready, true, JSON.stringify(schoolRuntime));
    assert.equal(schoolRuntime.source, "bundled");
    assert.equal(schoolRuntime.python, "3.12.16");
  }

  const browser = await chromium.launch({
    ...(process.env.RECEIPT_TEST_BROWSER_CHANNEL ? { channel: process.env.RECEIPT_TEST_BROWSER_CHANNEL } : {}),
  });
  try {
    const page = await browser.newPage();
    await page.goto(first.entry.href);
    await page.getByRole("heading", { name: "首次配置", exact: true }).waitFor();
    await page.getByLabel("配置预设").selectOption("ecnu-dase");
    assert.equal(await page.getByLabel("常用投递校区").inputValue(), "普陀校区");
    assert.ok(await page.getByLabel("协同审批人").inputValue());
    if (bundle) {
      await page.getByText("选择数据目录或迁移旧库", { exact: true }).click();
      await page.getByLabel("数据操作", { exact: true }).waitFor();
      recoveryWorkspace = await mkdtemp(path.join(tmpdir(), "票据簿 恢复测试-"));
      const selection = path.join(recoveryWorkspace, "拟选目录");
      await page.getByLabel("目标目录", { exact: true }).fill(selection);
      await page.getByRole("button", { name: "安排下次启动执行" }).click();
      await page.getByRole("button", { name: "取消待执行操作" }).click();
      await page.getByRole("button", { name: "保存并开始" }).waitFor();
      await assert.rejects(readdir(selection), { code: "ENOENT" });
      await page.getByText("选择数据目录或迁移旧库", { exact: true }).click();
    }
    await page.getByLabel("姓名", { exact: true }).fill("测试教师");
    await page.getByLabel("学院或部门").fill("示例学院");
    await page.getByLabel("常用投递校区").selectOption("闵行校区");
    await page.getByLabel("协同审批人").fill("00000000/示例审批人");
    await page.getByLabel("委托财务打印").uncheck();
    await page.getByRole("button", { name: "保存并开始" }).click();
    await page.getByText("还没有进行中的票据集", { exact: true }).waitFor();
    const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
    const versionLabel = page.getByTitle("应用版本");
    assert.equal(await versionLabel.textContent(), `v${version}`);
    const bounds = await versionLabel.boundingBox();
    const viewport = page.viewportSize();
    assert.ok(bounds && viewport);
    assert.ok(viewport.width - bounds.x - bounds.width < 24);
    assert.ok(viewport.height - bounds.y - bounds.height < 24);
    await page.route("**/api/app-update", (route) => route.fulfill({ json: { status: "development", version } }));
    await versionLabel.click();
    const notes = page.getByRole("dialog", { name: `版本说明 · v${version}` });
    const githubStar = notes.getByRole("link", { name: "前往 GitHub 为项目加星" });
    assert.equal(await githubStar.getAttribute("href"), "https://github.com/morningD/Guanzizai-Receipt");
    assert.equal(await notes.getByText(/未发布（开发中）/).count(), 0);
    assert.equal(await githubStar.evaluate((element) => getComputedStyle(element.closest("header")).position), "sticky");
    await notes.getByText(/v0\.1\.1.*2026-12-02/).waitFor();
    await notes.getByRole("button", { name: "检查并更新" }).click();
    await notes.getByRole("status").getByText("开发模式检查完成。没有下载或替换程序文件。").waitFor();
    await notes.getByRole("button", { name: "关闭版本说明" }).click();
    assert.equal(await page.getByRole("button", { name: "系统设置" }).count(), 0);
    await page.getByTitle("用户信息配置").click();
    const users = page.getByRole("dialog", { name: "已录入用户" });
    if (bundle) {
      await users.getByRole("button", { name: "数据目录与备份" }).click();
      const library = page.getByRole("dialog", { name: "数据目录与备份" });
      await library.getByLabel("数据操作").waitFor();
      await library.getByRole("button", { name: "关闭数据目录与备份" }).click();
      await page.getByTitle("用户信息配置").click();
    }
    await users.getByRole("button").filter({ hasText: "测试教师" }).click();
    const profile = page.getByRole("dialog", { name: "用户信息" });
    await profile.getByRole("tab", { name: "系统凭证" }).click();
    await profile.getByLabel("协同审批人").waitFor();
    assert.equal(await profile.getByLabel("配置预设").inputValue(), "ecnu-dase");
    assert.equal(await profile.getByLabel("协同审批人").inputValue(), "00000000/示例审批人");
    const campusBox = await profile.getByLabel("常用投递校区").boundingBox();
    const approverBox = await profile.getByLabel("协同审批人").boundingBox();
    const printBox = await profile.getByLabel("委托财务打印").boundingBox();
    assert.ok(campusBox && approverBox && printBox && Math.abs(campusBox.y - approverBox.y) < 2);
    assert.ok(printBox.y >= campusBox.y && printBox.y + printBox.height <= campusBox.y + campusBox.height);
    assert.ok(printBox.width <= 20 && printBox.height <= 20);
    assert.equal(await profile.getByRole("button", { name: "保存投递设置" }).count(), 0);
    await profile.getByRole("button", { name: "保存", exact: true }).click();
    await profile.waitFor({ state: "hidden" });
    const profileFixture = (await (await first.request("/api/user-profiles")).json()).profiles[0];
    const settingsUrl = `/api/settings?profileId=${encodeURIComponent(profileFixture.id)}`;
    const originalSettings = (await (await first.request(settingsUrl)).json()).settings;
    const fixtureSettings = { version: 1, presetId: "general", delivery: { campus: "", approver: "", printByFinance: false } };
    await first.request("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profileId: profileFixture.id, settings: fixtureSettings }) });
    await page.route("**/api/user-profiles", async (route) => {
      if (route.request().method() === "POST") { await route.fulfill({ json: { ok: true } }); return; }
      const response = await route.fetch();
      const body = await response.json();
      body.profiles[0].profile.organization = "数据科学与工程学院";
      body.profiles[0].profile.schoolSsoVerifiedAt = "2026-01-01T00:00:00Z";
      await route.fulfill({ response, json: body });
    });
    await page.reload();
    await page.getByTitle("用户信息配置").click();
    await page.getByRole("dialog", { name: "已录入用户" }).getByRole("button").filter({ hasText: "测试教师" }).click();
    await profile.getByRole("tab", { name: "系统凭证" }).click();
    await profile.getByLabel("配置预设").waitFor();
    const waitPreset = async (expected) => {
      const deadline = Date.now() + 5000;
      let actual = await profile.getByLabel("配置预设").inputValue();
      while (actual !== expected && Date.now() < deadline) {
        await page.waitForTimeout(50);
        actual = await profile.getByLabel("配置预设").inputValue();
      }
      assert.equal(actual, expected);
    };
    await waitPreset("ecnu-dase");
    assert.equal(await profile.getByRole("button", { name: "确认使用推荐预设" }).count(), 0);
    assert.deepEqual((await (await first.request(settingsUrl)).json()).settings, fixtureSettings);
    await profile.getByRole("button", { name: "取消" }).click();
    assert.deepEqual((await (await first.request(settingsUrl)).json()).settings, fixtureSettings);
    await page.getByTitle("用户信息配置").click();
    await page.getByRole("dialog", { name: "已录入用户" }).getByRole("button").filter({ hasText: "测试教师" }).click();
    await profile.getByRole("tab", { name: "系统凭证" }).click();
    await waitPreset("ecnu-dase");
    await profile.getByRole("button", { name: "保存", exact: true }).click();
    await profile.waitFor({ state: "hidden" });
    assert.equal((await (await first.request(settingsUrl)).json()).settings.presetMode, "automatic");
    await page.getByTitle("用户信息配置").click();
    await page.getByRole("dialog", { name: "已录入用户" }).getByRole("button").filter({ hasText: "测试教师" }).click();
    await profile.getByRole("tab", { name: "系统凭证" }).click();
    await profile.getByLabel("协同审批人").fill("00000002/手动测试");
    assert.equal(await profile.getByLabel("配置预设").inputValue(), "general");
    await profile.getByRole("button", { name: "保存", exact: true }).click();
    await profile.waitFor({ state: "hidden" });
    const manuallySaved = (await (await first.request(settingsUrl)).json()).settings;
    assert.equal(manuallySaved.presetId, "general");
    assert.equal(manuallySaved.presetMode, "manual");
    assert.equal(manuallySaved.delivery.approver, "00000002/手动测试");
    await page.getByTitle("用户信息配置").click();
    await page.getByRole("dialog", { name: "已录入用户" }).getByRole("button").filter({ hasText: "测试教师" }).click();
    await profile.getByRole("tab", { name: "系统凭证" }).click();
    assert.equal(await profile.getByLabel("配置预设").inputValue(), "general");
    assert.equal(await profile.getByLabel("协同审批人").inputValue(), "00000002/手动测试");
    await profile.getByRole("button", { name: "取消" }).click();
    await first.request("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profileId: profileFixture.id, settings: originalSettings }) });
    await page.unroute("**/api/user-profiles");
    await page.reload();
    const privateValue = "虚构票据与凭据 fixture-local-secret";
    const operation = await page.evaluate(async (sensitive) => {
      const response = await fetch("/api/auto-classify?fixture=" + encodeURIComponent(sensitive), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ background: true, folder: sensitive }),
      });
      return { status: response.status, id: response.headers.get("X-Receipt-Operation-Id") };
    }, privateValue);
    assert.equal(operation.status, 202);
    assert.ok(operation.id);
    await page.getByRole("button", { name: "历史日志", exact: true }).click();
    const historyDialog = page.getByRole("dialog", { name: "历史日志" });
    await historyDialog.getByRole("button", { name: "导出反馈日志" }).click();
    const preview = historyDialog.getByLabel("诊断内容预览");
    await preview.waitFor();
    const previewText = await preview.inputValue();
    const { events } = JSON.parse(previewText);
    const related = events.filter((event) => event.operationId === operation.id);
    assert.ok(related.some((event) => event.source === "browser" && event.status === 202));
    assert.ok(related.some((event) => event.source === "server" && event.status === 202));
    assert.ok(related.some((event) => event.source === "server" && event.event === "failed"));
    const failure = related.find((event) => event.source === "server" && event.event === "failed");
    const started = related.find((event) => event.source === "server" && event.event === "started");
    const requestEvent = related.find((event) => event.source === "server" && event.status === 202);
    assert.match(failure.traceId, /^[0-9a-f]{32}$/);
    assert.equal(failure.traceId, started.traceId);
    assert.equal(failure.traceId, requestEvent.traceId);
    assert.equal(failure.failureCategory, "missing_input");
    for (const value of ["fixture-local-secret", "测试教师", "示例学院", JSON.stringify(dataRoot).slice(1, -1)]) {
      assert.ok(!previewText.includes(value));
    }
    const download = page.waitForEvent("download");
    await historyDialog.getByRole("button", { name: "下载反馈日志" }).click();
    assert.equal(await readFile(await (await download).path(), "utf8"), previewText + "\n");
    await historyDialog.getByRole("button", { name: "返回日志" }).click();
    await page.route("**/api/diagnostics", (route) => route.fulfill({ json: { version: "fixture", platform: "fixture", arch: "fixture", events: [], deviceEvents: [], incomplete: true, deviceIncomplete: true } }));
    await historyDialog.getByRole("button", { name: "导出反馈日志" }).click();
    await historyDialog.getByRole("alert").filter({ hasText: "部分诊断日志无法读取或不完整" }).waitFor();
    assert.deepEqual(JSON.parse(await historyDialog.getByLabel("诊断内容预览").inputValue()).incompleteSources, ["server", "device"]);
    await historyDialog.getByRole("button", { name: "返回日志" }).click();
    await page.unroute("**/api/diagnostics");
    await historyDialog.getByRole("button", { name: "关闭历史日志" }).click();
    const logFile = path.join(dataRoot, ".guanzizai", "logs", "diagnostics.jsonl");
    const historyFixture = Array.from({ length: 250 }, (_, index) => JSON.stringify({ t: 1700000000000 + index, level: "info", scope: "fixture", event: `history-fixture-${index}` })).join("\n") + "\n";
    await appendFile(logFile, historyFixture);
    const readableLogId = "2f0f3f34-1234-4567-8123-123456789abc";
    const readableTrace = "12345678901234567890123456789012";
    await appendFile(logFile, JSON.stringify({ t: 1700000000999, level: "info", scope: "classify", event: "started", traceId: readableTrace, spanId: "1111111111111111" }) + "\n");
    await appendFile(logFile, JSON.stringify({ t: 1700000001000, level: "error", scope: "classify", event: "failed", operationId: readableLogId, traceId: readableTrace, spanId: "2222222222222222", parentSpanId: "1111111111111111", durationMs: 25 }) + "\n");
    await page.getByRole("button", { name: "历史日志", exact: true }).click();
    await historyDialog.getByLabel("日志来源").waitFor();
    const readableLog = historyDialog.locator(".log-history-message").filter({ hasText: "材料识别失败 · 耗时 25 ms" });
    await readableLog.waitFor();
    assert.equal(await readableLog.getAttribute("title"), `操作编号：${readableLogId}\n链路编号：${readableTrace}\n步骤编号：2222222222222222\n上级步骤：1111111111111111`);
    await historyDialog.locator(".log-history-message").filter({ hasText: "history-fixture-249" }).waitFor();
    const historyList = historyDialog.getByLabel("历史日志记录");
    await historyList.evaluate((element) => { element.scrollTop = 0; element.dispatchEvent(new Event("scroll")); });
    await historyDialog.locator(".log-history-message").filter({ hasText: "history-fixture-149" }).waitFor();
    const messages = await historyDialog.locator(".log-history-message").allTextContents();
    const indexes = messages.flatMap((message) => { const match = message.match(/history-fixture-(\d+)/); return match ? [Number(match[1])] : []; });
    assert.ok(indexes.length > 100);
    assert.ok(indexes.every((index, position) => position === 0 || indexes[position - 1] < index));
    await appendFile(logFile, JSON.stringify({ t: 1700000001000, level: "warn", scope: "fixture", event: "history-fixture-250" }) + "\n");
    await historyDialog.locator(".log-history-message").filter({ hasText: "history-fixture-250" }).waitFor({ timeout: 10000 });
    for (const value of ["DEBUG", "INFO", "WARN", "ERROR"]) assert.ok(await historyDialog.getByRole("checkbox", { name: value }).isChecked());
    for (const value of ["DEBUG", "INFO", "ERROR"]) await historyDialog.getByRole("checkbox", { name: value }).uncheck();
    await historyDialog.locator(".log-history-message").filter({ hasText: "history-fixture-250" }).waitFor();
    assert.equal(await historyDialog.locator(".log-history-message").filter({ hasText: "history-fixture-249" }).count(), 0);
    await appendFile(logFile, JSON.stringify({ t: 1700000002000, level: "warn", scope: "fixture", event: "history-live-warn" }) + "\n");
    await historyDialog.locator(".log-history-message").filter({ hasText: "history-live-warn" }).waitFor({ timeout: 10000 });
    await historyDialog.getByRole("checkbox", { name: "WARN" }).uncheck();
    await historyDialog.getByText("请选择要显示的日志等级。").waitFor();
    await historyDialog.getByRole("checkbox", { name: "WARN" }).check();
    await historyDialog.getByRole("checkbox", { name: "INFO" }).check();
    await historyDialog.locator(".log-history-message").filter({ hasText: "history-fixture-249" }).waitFor();
    await historyDialog.getByRole("checkbox", { name: "ERROR" }).check();
    await historyDialog.getByLabel("日志模块").selectOption("classify");
    await historyDialog.getByLabel("搜索日志").fill("材料识别失败");
    await readableLog.waitFor();
    assert.equal(await historyDialog.locator(".log-history-message").filter({ hasText: "history-fixture-249" }).count(), 0);
    await historyDialog.getByLabel("搜索日志").fill("");
    await historyDialog.getByLabel("日志模块").selectOption("");
    await historyDialog.locator(".log-history-message").filter({ hasText: "history-fixture-249" }).waitFor();
    await readableLog.locator("..").getByRole("button", { name: "查看链路" }).click();
    await historyDialog.getByText(`链路编号：${readableTrace}`).waitFor();
    await historyDialog.locator(".log-trace-tree").getByText("材料识别失败 · 耗时 25 ms").waitFor();
    assert.equal(await historyDialog.locator(".log-trace-tree > ul > li > ul > li").count(), 1);
    await historyDialog.getByRole("button", { name: "返回日志" }).click();
    const historyDownload = page.waitForEvent("download");
    await historyDialog.getByRole("link", { name: "导出当前日志文件" }).click();
    const historyContent = await readFile(await (await historyDownload).path(), "utf8");
    assert.ok(historyContent.length > 0);
    assert.ok(!historyContent.includes("fixture-local-secret"));
    await historyDialog.getByRole("button", { name: "导出反馈日志" }).click();
    const diagnosticPreview = historyDialog.getByLabel("诊断内容预览");
    await diagnosticPreview.waitFor();
    assert.equal(await historyDialog.getByRole("link", { name: "前往 GitHub 反馈问题" }).getAttribute("href"), "https://github.com/morningD/Guanzizai-Receipt/issues/new");
    const diagnosticDownload = page.waitForEvent("download");
    await historyDialog.getByRole("button", { name: "下载反馈日志" }).click();
    assert.equal(await readFile(await (await diagnosticDownload).path(), "utf8"), (await diagnosticPreview.inputValue()) + "\n");
    await historyDialog.getByRole("button", { name: "返回日志" }).click();
    await historyDialog.getByRole("button", { name: "关闭历史日志" }).click();
    await page.getByRole("button", { name: "新建票据集", exact: true }).click();
    await page.getByRole("heading", { name: "新建票据集", exact: true }).waitFor();
    const createForm = page.locator("form.new-line-dialog");
    await createForm.getByRole("button", { name: "日常", exact: true }).click();
    await createForm.getByLabel("名称").fill("虚构上传测试票据集");
    await createForm.getByRole("button", { name: "创建票据集" }).click();
    const card = page.locator(".line-card").filter({ has: page.getByRole("heading", { name: /虚构上传测试票据集/ }) });
    await card.waitFor();
    const rowInput = card.locator(".requirement-row input[type=file]").first();
    await rowInput.waitFor({ state: "attached" });
    const classification = page.waitForResponse((response) => response.url().endsWith("/api/auto-classify") && response.request().method() === "POST");
    await rowInput.setInputFiles({ name: "虚构原始文件.txt", mimeType: "text/plain", buffer: Buffer.from("智谱华章 电子发票 发票号码 123456 开票日期 2026年10月1日 价税合计 80") });
    const classificationResponse = await classification;
    assert.equal(classificationResponse.status(), 200);
    const classificationRequest = classificationResponse.request().postDataJSON();
    assert.ok(classificationRequest.preferredRequirementId);
    assert.notEqual(classificationRequest.preferredRequirementId, "zhipu-invoice");
    const result = await classificationResponse.json();
    assert.equal(result.assignments.length, 1);
    assert.equal(result.assignments[0].requirementId, classificationRequest.preferredRequirementId);
    assert.equal(result.assignments[0].classificationSource, "manual");
    assert.ok(!result.assignments[0].path.endsWith("虚构原始文件.txt"), "固定版式识别后应规范命名");
    await page.getByText("已收录并识别 1 份材料").waitFor();
    const savedMeta = (await (await first.request("/api/receipt-meta")).json()).metadata;
    assert.equal(savedMeta[result.assignments[0].path].classifiedRequirementId, classificationRequest.preferredRequirementId);
    assert.equal(savedMeta[result.assignments[0].path].classificationSource, "manual");
    const staleMeta = { [result.assignments[0].path]: { classifiedRequirementId: "transport-payment", classifiedWorkflowNodeId: "transport-payment" } };
    await first.request("/api/receipt-meta", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ metadata: staleMeta }) });
    assert.equal((await (await first.request("/api/receipt-meta")).json()).metadata[result.assignments[0].path].classifiedRequirementId, classificationRequest.preferredRequirementId);
    const refreshRecognition = await first.request("/api/auto-classify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...classificationRequest, paths: [result.assignments[0].path], preferredRequirementId: undefined }) });
    assert.equal(refreshRecognition.status, 200);
    const refreshResult = await refreshRecognition.json();
    assert.equal(refreshResult.assignments[0].requirementId, classificationRequest.preferredRequirementId);
    assert.equal(refreshResult.assignments[0].path, result.assignments[0].path);
    const originalPath = result.assignments[0].path;
    const originalName = originalPath.split("/").pop();
    await card.getByTitle(`移除 ${originalName}（磁盘文件保留，归档时清理）`).click();
    await page.waitForFunction((filePath) => JSON.parse(localStorage.getItem("ecnu-receipt-desk:portable:v1") || "{}").removedPaths?.[filePath] === true, originalPath);
    assert.equal(await readFile(path.join(dataRoot, originalPath), "utf8"), "智谱华章 电子发票 发票号码 123456 开票日期 2026年10月1日 价税合计 80");
    const restoredClassification = page.waitForResponse((response) => response.url().endsWith("/api/auto-classify") && response.request().method() === "POST");
    await card.locator(".requirement-row input[type=file]").nth(1).setInputFiles({ name: "虚构原始文件.txt", mimeType: "text/plain", buffer: Buffer.from("智谱华章 电子发票 发票号码 123456 开票日期 2026年10月1日 价税合计 80") });
    const restoredResponse = await restoredClassification;
    assert.equal(restoredResponse.status(), 200);
    const restoredRequest = restoredResponse.request().postDataJSON();
    assert.deepEqual(restoredRequest.paths, [originalPath]);
    assert.notEqual(restoredRequest.preferredRequirementId, classificationRequest.preferredRequirementId);
    const restoredResult = await restoredResponse.json();
    assert.equal(restoredResult.assignments[0].requirementId, restoredRequest.preferredRequirementId);
    await page.waitForFunction((filePath) => !JSON.parse(localStorage.getItem("ecnu-receipt-desk:portable:v1") || "{}").removedPaths?.[filePath], originalPath);
    await page.getByText("已收录并识别 1 份材料").waitFor();
    const batches = [];
    let releaseFirstBatch;
    let firstBatchStarted;
    const firstStarted = new Promise((resolve) => { firstBatchStarted = resolve; });
    const release = new Promise((resolve) => { releaseFirstBatch = resolve; });
    await page.route("**/api/auto-classify", async (route) => {
      const body = route.request().postDataJSON();
      batches.push(body.paths);
      if (body.paths.length === 20) { firstBatchStarted(); await release; }
      await route.fulfill({ json: { assignments: body.paths.map((item) => ({ path: item, requirementId: body.preferredRequirementId ?? body.requirements[0].id })) } });
    });
    const nextInput = card.locator(".requirement-row input[type=file]").first();
    await nextInput.setInputFiles(Array.from({ length: 21 }, (_, index) => ({ name: `fixture-${index}.txt`, mimeType: "text/plain", buffer: Buffer.from(`unique fixture ${index}`) })));
    await firstStarted;
    await card.locator('.check-control[aria-busy="true"]').first().waitFor();
    await page.getByText("已收录并识别 1 份材料").waitFor({ state: "hidden" });
    assert.equal(await card.getByRole("button", { name: "批量补充" }).isEnabled(), true);
    await card.locator(".line-footer input[type=file]").setInputFiles({ name: "concurrent.txt", mimeType: "text/plain", buffer: Buffer.from("concurrent unique fixture") });
    await page.getByText("已收录并识别 1 份材料").waitFor();
    assert.ok(await card.locator('.check-control[aria-busy="true"]').count() > 0, "其他上传完成不能清除仍在识别中的状态");
    releaseFirstBatch();
    await page.getByText("已收录并识别 21 份材料").waitFor();
    assert.equal(await card.locator('.check-control[aria-busy="true"]').count(), 0);
    assert.deepEqual(batches.map((batch) => batch.length).sort((a, b) => a - b), [1, 1, 20]);
    assert.equal(new Set(batches.flat()).size, 22);
    await page.unroute("**/api/auto-classify");
    const importUrl = `/api/import?folder=${encodeURIComponent(classificationRequest.folder)}&filename=simultaneous.txt`;
    const imported = await Promise.all(["simultaneous one", "simultaneous two"].map((body) => first.request(importUrl, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body })));
    assert.deepEqual(imported.map((response) => response.status), [201, 201]);
    const importedPaths = await Promise.all(imported.map(async (response) => (await response.json()).path));
    assert.equal(new Set(importedPaths).size, 2);
    assert.deepEqual((await Promise.all(importedPaths.map((filePath) => readFile(path.join(dataRoot, filePath), "utf8")))).sort(), ["simultaneous one", "simultaneous two"]);
    const duplicates = await Promise.all([1, 2].map(() => first.request(`/api/import?folder=${encodeURIComponent(classificationRequest.folder)}&filename=concurrent-duplicate.txt`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: "simultaneous duplicate" })));
    assert.deepEqual(duplicates.map((response) => response.status).sort(), [200, 201]);
  } finally {
    await browser.close();
  }


  if (windows && bundle) {
    const fixtureSecret = "synthetic-test-password-" + "密钥";
    const fixtureAccount = "windows-test-account";
    const fixtureApiKey = "synthetic-test-api";
    const post = (url, body) => first.request(url, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const model = await (await first.request("/api/user-profiles")).json();
    const profile = model.profiles[0];
    profile.profile.schoolSsoAccount = fixtureAccount;
    assert.equal((await post("/api/user-profiles", { profiles: [profile] })).status, 200);
    assert.equal((await post("/api/user-credentials?profileId=profile-default", {
      schoolSsoAccount: fixtureAccount, schoolSsoPassword: fixtureSecret,
    })).status, 200);
    assert.equal((await post("/api/ai-api-key", { apiKey: fixtureApiKey })).status, 200);
    const credentialDir = path.join(dataRoot, ".guanzizai", "credentials");
    const encryptedFiles = await readdir(credentialDir);
    assert.equal(encryptedFiles.length, 2);
    for (const name of encryptedFiles) {
      assert.match(name, /^[a-f0-9]{64}\.dpapi$/);
      const data = await readFile(path.join(credentialDir, name));
      assert.ok(!data.includes(fixtureSecret) && !data.includes(fixtureApiKey) && !data.includes(fixtureAccount));
    }
    const status = await (await first.request("/api/user-credential-status?profileId=profile-default")).json();
    assert.equal(status.schoolSsoConfigured, true);
    const runtime = path.join(bundle, "runtime", "python");
    const checkPython = (scenario) => execFileSync(path.join(runtime, "python.exe"), [
      "-c", [
        "import sys",
        "sys.path.insert(0, sys.argv[1])",
        "from receipt_runtime import windows_school_credentials, school_session",
        "if sys.argv[2] == 'read':",
        "    assert windows_school_credentials() == tuple(sys.argv[3:])",
        "    assert school_session('treasury') != school_session('elab')",
        "else:",
        "    try: school_session('treasury')",
        "    except RuntimeError: pass",
        "    else: raise AssertionError('unsafe profile accepted')",
      ].join("\n"), path.join(bundle, "app", "tools"), scenario, fixtureAccount, fixtureSecret,
    ], { env: { ...process.env, RECEIPT_DATA_ROOT: dataRoot, PYTHONDONTWRITEBYTECODE: "1", PYTHONPATH: path.join(runtime, "site-packages"), PYTHONNOUSERSITE: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    checkPython("read");
    profile.profile.schoolSsoAccount = "different-account";
    assert.equal((await post("/api/user-profiles", { profiles: [profile] })).status, 200);
    checkPython("mismatch");
    profile.profile.schoolSsoAccount = fixtureAccount;
    const secondProfile = { ...profile, id: "user-other", profile: { ...profile.profile, schoolSsoAccount: "other-account" } };
    assert.equal((await post("/api/user-credentials?profileId=user-other", {
      schoolSsoAccount: "other-account", schoolSsoPassword: fixtureSecret,
    })).status, 200);
    assert.equal((await post("/api/user-profiles", { profiles: [profile, secondProfile] })).status, 200);
    checkPython("multiple");
    assert.equal((await post("/api/user-profiles", { profiles: [profile] })).status, 200);
  }

  const fixture = "虚构测试票据\n总额 CNY 12.00";
  const uploaded = await first.request("/api/import?filename=" + encodeURIComponent("示例 票据.txt"), {
    method: "POST", body: fixture,
  });
  assert.equal(uploaded.status, 201);
  const material = (await uploaded.json()).path;
  assert.equal(await readFile(path.join(dataRoot, material), "utf8"), fixture);
  assert.equal(await (await first.request("/materials/" + encodeURIComponent(material))).text(), fixture);

  if (bundle && process.env.RECEIPT_REQUIRE_SCHOOL_RUNTIME === "1") {
    const archive = await first.request("/api/download-selected", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ paths: [material] }),
    });
    assert.equal(archive.status, 200);
    assert.equal(archive.headers.get("content-type"), "application/zip");
    const zip = Buffer.from(await archive.arrayBuffer());
    assert.equal(zip.subarray(0, 4).toString("hex"), "504b0304");
    assert.ok(zip.includes(Buffer.from(path.posix.basename(material))), "ZIP 应保留中文文件名");
  }

  let printFixture;
  if (windows && bundle) {
    const printers = await first.request("/api/printers");
    assert.equal(printers.status, 200, await printers.clone().text());
    assert.equal((await printers.json()).platform, "win32");
    const fixtureRoot = path.join(dataRoot, "fixture");
    await mkdir(fixtureRoot);
    const python = path.join(bundle, "runtime", "python", "python.exe");
    const pdf = path.join(fixtureRoot, "示例 预览.pdf");
    const docx = path.join(fixtureRoot, "示例 文档.docx");
    execFileSync(python, ["-c", [
      "import sys, zipfile",
      "from pypdf import PdfWriter",
      "w = PdfWriter()",
      "w.add_blank_page(width=420, height=595)",
      "w.add_blank_page(width=595, height=420)",
      "w.write(sys.argv[1])",
      "with zipfile.ZipFile(sys.argv[2], 'w') as z:",
      "    z.writestr('word/document.xml', '<document><p><t>虚构文档预览</t></p></document>')",
    ].join("\n"), pdf, docx], { env: {
      ...process.env, PYTHONPATH: path.join(bundle, "runtime", "python", "site-packages"), PYTHONDONTWRITEBYTECODE: "1",
    }});
    const upload = async (source) => {
      const response = await first.request("/api/import?filename=" + encodeURIComponent(path.basename(source)), {
        method: "POST", body: await readFile(source),
      });
      assert.equal(response.status, 201, await response.clone().text());
      return (await response.json()).path;
    };
    const pdfPath = await upload(pdf);
    const pdfImage = await first.request("/api/preview?path=" + encodeURIComponent(pdfPath));
    assert.equal(pdfImage.status, 200, await pdfImage.clone().text());
    assert.equal(pdfImage.headers.get("content-type"), "image/png");
    assert.equal(Buffer.from(await pdfImage.arrayBuffer()).subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    const office = await first.request("/api/preview?path=" + encodeURIComponent(await upload(docx)));
    assert.equal(office.status, 200);
    assert.match(await office.text(), /虚构文档预览/);

    // Exercise the native print-page callback without sending a job to a physical printer.
    const runWindowsMaterials = (args) => execFileSync("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
      path.join(bundle, "app", "tools", "windows-materials.ps1"), ...args,
    ], { encoding: "utf8", windowsHide: true, timeout: 40_000 });
    const virtual = JSON.parse(runWindowsMaterials(["-Operation", "printers"]))
      .find((printer) => printer.virtual && printer.name === "Microsoft Print to PDF");
    if (virtual) {
      const output = path.join(fixtureRoot, "虚拟打印.pdf");
      runWindowsMaterials(["-Operation", "print", "-Printer", virtual.name, "-Source", pdf,
        "-JobName", "Receipt smoke test", "-Output", output]);
      const waitForOutput = async () => {
        for (let attempt = 0; attempt < 30; attempt++) {
          const bytes = await readFile(output).catch(() => Buffer.alloc(0));
          if (bytes.includes(Buffer.from("%%EOF"))) return bytes;
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        throw new Error("虚拟打印机未生成完整 PDF");
      };
      assert.match((await waitForOutput()).subarray(0, 8).toString("ascii"), /^%PDF-/);
      const pageCount = execFileSync(python, ["-c", "import sys; from pypdf import PdfReader; print(len(PdfReader(sys.argv[1]).pages))", output], { encoding: "utf8", env: {
        ...process.env, PYTHONPATH: path.join(bundle, "runtime", "python", "site-packages"), PYTHONDONTWRITEBYTECODE: "1",
      }});
      assert.equal(pageCount.trim(), "2");
      console.log("Windows 原生打印已输出两页合成 PDF");
    } else console.log("Runner 无 Microsoft Print to PDF 驱动，跳过虚拟出纸检查");

    // Confirming a queued job writes the existing content-hash record after service restart.
    printFixture = { path: pdfPath, hash: createHash("sha256").update(await readFile(pdf)).digest("hex"), date: "2026-01-15" };
    await writeFile(path.join(dataRoot, ".guanzizai", "print-pending.json"), JSON.stringify({
      [printFixture.hash]: { date: printFixture.date },
    }));
  }

  await stop();
  const second = await start();
  if (printFixture) {
    const before = await (await second.request("/api/print-log")).json();
    assert.deepEqual(before.unconfirmedHashes, [printFixture.hash]);
    assert.equal(before.entries[printFixture.hash], undefined);
    const original = path.join(dataRoot, printFixture.path);
    const renamed = printFixture.path.replace(/[^/]+$/, "改名后.pdf");
    await writeFile(path.join(dataRoot, renamed), await readFile(original));
    const confirmed = await second.request("/api/print-confirm", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paths: [renamed], printed: true }),
    });
    assert.equal(confirmed.status, 200);
    const result = await confirmed.json();
    assert.deepEqual(result.unconfirmedHashes, []);
    assert.equal(result.entries[printFixture.hash], printFixture.date);
  }
  const setup = await (await second.request("/api/first-run")).json();
  assert.equal(setup.completed, true);
  const secondSetup = await second.request("/api/first-run", { method: "PUT", body: JSON.stringify({ campus: "普陀校区" }) });
  assert.equal((await secondSetup.json()).delivery.campus, "闵行校区");
  assert.deepEqual(setup.delivery, { campus: "闵行校区", approver: "00000000/示例审批人", printByFinance: false });
  const defaultSettings = (await (await second.request("/api/settings?profileId=profile-default")).json()).settings;
  assert.deepEqual(defaultSettings.delivery, setup.delivery);
  const alternateDelivery = { campus: "普陀校区", approver: "00000001/另一位", printByFinance: true };
  const saveAlternate = await second.request("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profileId: "user-smoke", settings: { presetId: "general", delivery: alternateDelivery } }) });
  assert.equal(saveAlternate.status, 200);
  assert.deepEqual((await (await second.request("/api/settings?profileId=user-smoke")).json()).settings.delivery, alternateDelivery);
  assert.deepEqual((await (await second.request("/api/settings?profileId=profile-default")).json()).settings, defaultSettings);
  const profiles = (await (await second.request("/api/user-profiles")).json()).profiles;
  assert.equal(profiles[0].profile.chineseName, "测试教师");
  assert.equal(profiles[0].profile.organization, "示例学院");
  if (windows && bundle) {
    const status = await (await second.request("/api/user-credential-status?profileId=profile-default")).json();
    assert.equal(status.schoolSsoConfigured, true);
    const treasury = await (await second.request("/api/treasury-status")).json();
    assert.equal(treasury.state, "stale");
  }
  const files = await (await second.request("/api/materials")).json();
  assert.ok(files.some((file) => file.path === material), "重启后应找到导入文件");
  // Split a synthetic cloud expense carrying a node-classified fee schedule without an expense link.
  const folder = "01_报销材料/10_办理中/2026/示例票据集";
  const attachment = `${folder}/示例费用清单.txt`;
  const metadataPath = path.join(dataRoot, "data", "receipt-meta.json");
  await mkdir(path.join(dataRoot, folder), { recursive: true });
  await writeFile(path.join(dataRoot, attachment), fixture);
  const meta = { metadata: { [attachment]: { classifiedWorkflowNodeId: "cloud-fee-schedule" } } };
  await writeFile(metadataPath, JSON.stringify(meta));
  const sourceLineId = "split-smoke-source";
  const expenseId = "split-smoke-expense";
  const evidenceId = "split-smoke-evidence";
  const send = (url, method, body) => second.request(url, {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const saved = await send("/api/model-state", "PUT", {
    sets: [{ id: sourceLineId, kind: "日常", title: "示例票据集", folder, status: "active" }],
    expenses: [{ id: expenseId, setId: sourceLineId, typeId: "cloud-service", currency: "CNY", amountCny: 12, status: "identified" }],
    evidence: [{ id: evidenceId, path: attachment, typeId: "fee-schedule", extracted: {} }],
    links: [],
  });
  assert.equal(saved.status, 200);
  const response = await send("/api/split-line", "POST", { sourceLineId, expenseIds: [expenseId] });
  const split = await response.json();
  assert.equal(response.status, 200, JSON.stringify(split));
  assert.equal(split.moved, 1, JSON.stringify(split));
  const newPath = `${split.folder}/示例费用清单.txt`;
  assert.equal(await readFile(path.join(dataRoot, newPath), "utf8"), fixture);
  await assert.rejects(readFile(path.join(dataRoot, attachment)), { code: "ENOENT" });
  assert.deepEqual(JSON.parse(await readFile(metadataPath, "utf8")).metadata, { [newPath]: meta.metadata[attachment] });

  if (!bundle) {
    assert.equal((await (await second.request("/api/workspaces")).json()).initialized, false);
    const register = (profileId, confirmLegacyOwner = false) => second.request("/api/workspaces", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profileId, confirmLegacyOwner }),
    });
    assert.equal((await register("user-owner")).status, 409);
    assert.equal((await register("user-owner", true)).status, 200);
    assert.equal((await register("user-other")).status, 200);
    assert.equal((await second.request("/api/receipt-lines")).status, 409);
    for (const [id, name] of [["user-owner", "用户甲"], ["user-other", "用户乙"]]) {
      const response = await second.request(`/workspace/${id}/api/user-profiles`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profiles: [{ id, profile: { chineseName: name, avatar: "🙂" }, updatedAt: "" }] }) });
      assert.equal(response.status, 200);
    }
    const otherMeta = { metadata: { "fixture.pdf": { note: "other user" } } };
    assert.equal((await second.request("/workspace/user-other/api/receipt-meta", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(otherMeta) })).status, 200);
    assert.deepEqual(await (await second.request("/workspace/user-other/api/receipt-meta")).json(), otherMeta);
    assert.deepEqual(JSON.parse(await readFile(metadataPath, "utf8")).metadata, { [newPath]: meta.metadata[attachment] });
    const otherLine = { id: "other-only", title: "另一用户测试票据", kind: "日常", status: "active", folder: "01_报销材料/10_办理中/另一用户测试票据", createdAt: "2026-01-01", requirements: [], groups: [], attachments: [], notes: [] };
    assert.equal((await second.request("/workspace/user-other/api/receipt-lines", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lines: [otherLine] }) })).status, 200);
    const scopedBrowser = await chromium.launch({ ...(process.env.RECEIPT_TEST_BROWSER_CHANNEL ? { channel: process.env.RECEIPT_TEST_BROWSER_CHANNEL } : {}) });
    try {
      const context = await scopedBrowser.newContext();
      const ownerPage = await context.newPage();
      await ownerPage.goto(second.entry.href);
      await ownerPage.waitForURL("**/?workspace=yonghujia");
      await ownerPage.getByRole("button", { name: "AI 后端设置" }).click();
      const defaultAi = ownerPage.getByRole("dialog", { name: "识别后端" });
      await defaultAi.getByRole("checkbox", { name: "将 AI 后端配置用于所有用户" }).waitFor({ state: "visible" });
      await defaultAi.getByRole("button", { name: "取消", exact: true }).click();
      const otherPage = await context.newPage();
      await Promise.all([ownerPage.goto(`${second.origin}/?workspace=user-owner`), otherPage.goto(`${second.origin}/?workspace=user-other`)]);
      await otherPage.getByRole("heading", { name: "另一用户测试票据", exact: true }).waitFor();
      assert.equal(await ownerPage.getByRole("heading", { name: "另一用户测试票据", exact: true }).count(), 0);
      await ownerPage.getByRole("button", { name: "AI 后端设置" }).click();
      const aiOwner = ownerPage.getByRole("dialog", { name: "识别后端" });
      await aiOwner.getByRole("button", { name: "Codex CLI" }).click();
      await aiOwner.getByRole("checkbox", { name: "将 AI 后端配置用于所有用户" }).check();
      await aiOwner.getByRole("button", { name: "保存", exact: true }).click();
      await aiOwner.waitFor({ state: "hidden" });
      await otherPage.getByRole("button", { name: "AI 后端设置" }).click();
      const aiOther = otherPage.getByRole("dialog", { name: "识别后端" });
      await otherPage.waitForFunction(() => [...document.querySelectorAll("label")].some((label) => label.textContent?.includes("将 AI 后端配置用于所有用户") && label.querySelector("input")?.checked));
      assert.equal(await aiOther.getByRole("checkbox", { name: "将 AI 后端配置用于所有用户" }).isChecked(), true);
      assert.equal(await aiOther.getByRole("button", { name: "Codex CLI" }).getAttribute("class"), "selected");
      await aiOther.getByRole("button", { name: "取消", exact: true }).click();
      const upload = await second.request(`/workspace/user-other/api/import?folder=${encodeURIComponent(otherLine.folder)}&filename=only-other.txt`, { method: "POST", body: "other-user-file" });
      assert.equal(upload.status, 201);
      const otherFile = (await upload.json()).path;
      const fileUrl = "/materials/" + otherFile.split("/").map(encodeURIComponent).join("/");
      assert.equal(await otherPage.evaluate(async (url) => (await fetch(url)).text(), fileUrl), "other-user-file");
      assert.notEqual(await ownerPage.evaluate(async (url) => (await fetch(url)).status, fileUrl), 200);
      await otherPage.reload();
      await otherPage.getByRole("heading", { name: "另一用户测试票据", exact: true }).waitFor();
      assert.equal(await ownerPage.getByRole("heading", { name: "另一用户测试票据", exact: true }).count(), 0);
      await ownerPage.getByTitle("用户信息配置").click();
      await ownerPage.getByRole("dialog", { name: "切换用户" }).getByRole("button", { name: /用户乙/ }).click();
      await ownerPage.waitForURL("**/?workspace=yonghuyi");
      await ownerPage.getByRole("heading", { name: "另一用户测试票据", exact: true }).waitFor();
      await ownerPage.getByTitle("用户信息配置").click();
      const switcher = ownerPage.getByRole("dialog", { name: "切换用户" });
      await switcher.getByRole("button", { name: "添加用户" }).click();
      await switcher.getByLabel("姓名").fill("用户丙");
      await switcher.getByRole("button", { name: "创建并切换" }).click();
      await ownerPage.waitForURL("**/?workspace=yonghubing");
      await ownerPage.getByText("还没有进行中的票据集", { exact: true }).waitFor();
      await otherPage.getByRole("heading", { name: "另一用户测试票据", exact: true }).waitFor();
      await ownerPage.getByTitle("用户信息配置").click();
      const removeDialog = ownerPage.getByRole("dialog", { name: "切换用户" });
      const candidate = removeDialog.getByRole("button", { name: /用户甲/ });
      const position = await candidate.boundingBox();
      assert.ok(position);
      await ownerPage.mouse.move(position.x + position.width / 2, position.y + position.height / 2);
      await ownerPage.mouse.down();
      await ownerPage.waitForTimeout(3_100);
      await ownerPage.mouse.up();
      const confirmation = removeDialog.getByText("将该用户及其票据移入回收站？", { exact: false });
      await confirmation.waitFor({ state: "visible" });
      await removeDialog.getByRole("button", { name: "取消", exact: true }).first().click();
      assert.equal(await confirmation.count(), 0);
      if (process.platform === "darwin") {
        const profiles = await (await second.request("/api/workspaces")).json();
        const user = profiles.profiles.find((item) => item.label === "用户丙");
        assert.ok(user?.id);
        const own = removeDialog.getByRole("button", { name: /用户丙/ });
        const point = await own.boundingBox(); assert.ok(point);
        await ownerPage.mouse.move(point.x + point.width / 2, point.y + point.height / 2);
        await ownerPage.mouse.down(); await ownerPage.waitForTimeout(3_100); await ownerPage.mouse.up();
        await removeDialog.getByRole("button", { name: "确认移入" }).click();
        await ownerPage.waitForURL("**/?workspace=yonghujia");
        const discarded = path.join(homedir(), ".Trash", user.id);
        const marker = JSON.parse(await readFile(path.join(discarded, ".guanzizai/workspace-recovery.json"), "utf8"));
        assert.equal(marker.profileId, user.id);
        await rename(discarded, path.join(dataRoot, ".guanzizai", "workspaces", user.id));
        await ownerPage.getByTitle("用户信息配置").click();
        const restoreDialog = ownerPage.getByRole("dialog", { name: "切换用户" });
        await restoreDialog.getByRole("button", { name: "恢复 用户丙" }).click();
        await ownerPage.waitForURL("**/?workspace=yonghubing");
        await otherPage.getByRole("heading", { name: "另一用户测试票据", exact: true }).waitFor();
      }
      await context.close();
    } finally { await scopedBrowser.close(); }
  }

  if (bundle) {
    const legacyFolder = "01_报销材料/90_已归档/2026/恢复后的示例票据";
    const receipt = `${legacyFolder}/虚构原件.txt`;
    await mkdir(path.join(dataRoot, legacyFolder), { recursive: true });
    await writeFile(path.join(dataRoot, receipt), fixture);
    // A former app may have persisted only its model, without a receipt-lines mirror.
    const legacyOverride = { "recovery-line:fixture": true };
    const legacyBatch = { id: "recovery-batch", title: "合成批次", status: "draft", receiptPaths: [receipt] };
    await writeFile(path.join(dataRoot, "data", "reimbursement-model.json"), JSON.stringify({
      schemaVersion: 2, migrated: true,
      sets: [{ id: "recovery-line", title: "恢复后的示例票据", status: "archived", kind: "日常",
        folder: legacyFolder, createdAt: "2026-01-01", archivedAt: "2026-01-15T01:00:00.000Z",
        requirements: [], attachments: [], notes: [] }],
      evidence: [], expenses: [], links: [], exchangeRates: [],
      batches: [legacyBatch], requirementOverrides: legacyOverride,
    }));
    await rm(path.join(dataRoot, "data", "receipt-lines.json"), { force: true });
    assert.ok(recoveryWorkspace);
    const backup = path.join(recoveryWorkspace, "示例备份");
    const restored = path.join(recoveryWorkspace, "恢复的新库");
    const schedule = (app, body) => app.request("/api/data-library", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const queuedBackup = await schedule(second, { action: "backup", destination: backup });
    assert.equal(queuedBackup.status, 200, await queuedBackup.clone().text());
    const queuedBackupBody = await queuedBackup.json();
    assert.equal(queuedBackupBody.pending.action, "backup");
    await assert.rejects(readFile(path.join(backup, newPath)), { code: "ENOENT" });
    await stop();
    const afterBackup = await start();
    assert.equal(await readFile(path.join(backup, newPath), "utf8"), fixture);
    let deviceEntries = [];
    for (let attempt = 0; attempt < 100; attempt++) {
      const response = await afterBackup.request("/api/log-history?source=device");
      if (response.ok) deviceEntries = (await response.json()).entries.map((line) => JSON.parse(line));
      if (deviceEntries.some((event) => event.event === "backup.completed")) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const backupEvents = deviceEntries.filter((event) => event.operationId === queuedBackupBody.pending.id);
    assert.deepEqual(backupEvents.map((event) => event.event).sort(), ["backup.completed", "backup.scheduled"]);
    assert.ok(!JSON.stringify(backupEvents).includes(recoveryWorkspace));
    const backupDiagnostics = await (await afterBackup.request("/api/diagnostics")).json();
    assert.ok(backupDiagnostics.deviceEvents.some((event) => event.event === "backup.completed" && event.operationId === queuedBackupBody.pending.id));
    assert.ok(!JSON.stringify(backupDiagnostics.deviceEvents).includes(recoveryWorkspace));
    const queuedRestore = await schedule(afterBackup, { action: "restore", source: backup, destination: restored });
    assert.equal(queuedRestore.status, 200, await queuedRestore.clone().text());
    await stop();
    const afterRestore = await start();
    const restoredStatus = await (await afterRestore.request("/api/data-library")).json();
    assert.equal(restoredStatus.active, await realpath(restored));
    assert.equal(restoredStatus.last.status, "completed");
    assert.equal((await (await afterRestore.request("/api/first-run")).json()).completed, true);
    assert.equal(await (await afterRestore.request("/materials/" + encodeURIComponent(newPath))).text(), fixture);
    assert.equal(await readFile(path.join(dataRoot, newPath), "utf8"), fixture);
    const restoredBrowser = await chromium.launch({
      ...(process.env.RECEIPT_TEST_BROWSER_CHANNEL ? { channel: process.env.RECEIPT_TEST_BROWSER_CHANNEL } : {}),
    });
    try {
      const page = await restoredBrowser.newPage();
      await page.goto(afterRestore.entry.href);
      await page.getByRole("navigation", { name: "报销状态" }).getByRole("button", { name: /已归档/ }).click();
      await page.getByText("恢复后的示例票据", { exact: true }).waitFor();
      const { model } = await (await afterRestore.request("/api/model-state")).json();
      assert.deepEqual(model.batches, [legacyBatch]);
      assert.deepEqual(model.requirementOverrides, legacyOverride);
      assert.equal(model.sets.find((line) => line.id === "recovery-line").archivedAt, "2026-01-15T01:00:00.000Z");
    } finally { await restoredBrowser.close(); }
    console.log("解包版数据备份、恢复与旧库冷启动通过");
  }

  console.log("独立服务冒烟通过");
} finally {
  await stop();
  await rm(dataRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  if (recoveryWorkspace) await rm(recoveryWorkspace, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  if (managementFile) await rm(managementFile, { force: true });
}
