import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSettingsStore, readAiSettings, writeAiSettings, readPrintSettings, writePrintSettings } from "./settings";
import { resolveDelivery } from "../src/settings";

const directories: string[] = [];
async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), "receipt-settings-test-"));
  directories.push(root);
  return { root, store: createSettingsStore(root) };
}
afterEach(async () => { await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });
const delivery = { campus: "闵行校区" as const, approver: "00000000/示例", printByFinance: false };

describe("投递设置", () => {
  it("保存后重启可读取，并由票据集设置优先", async () => {
    const { root, store } = await setup();
    expect(await store.read()).toBeNull();
    const settings = await store.save({ presetId: "ecnu-dase", delivery });
    expect(await createSettingsStore(root).read()).toEqual(settings);
    expect(resolveDelivery(undefined, settings, undefined)).toEqual(delivery);
    const line = { ...delivery, campus: "普陀校区" as const };
    expect(resolveDelivery(line, settings, undefined)).toEqual(line);
  });
  it("迁移不会覆盖已保存的设置或并发写入的新值", async () => {
    const { store } = await setup();
    const saved = await store.save({ delivery });
    expect(await store.save({ delivery: { ...delivery, campus: "普陀校区" } }, true)).toEqual(saved);
    const updated = { ...delivery, campus: "普陀校区" as const };
    await Promise.all([store.save({ delivery: updated }), store.save({ delivery }, true)]);
    expect((await store.read())?.delivery).toEqual(updated);
  });
  it("不同用户资料独立保存，保留旧版读取字段", async () => {
    const { root, store } = await setup();
    await store.save({ presetId: "ecnu-dase", delivery });
    const other = { ...delivery, campus: "普陀校区" as const, approver: "00000001/另一位" };
    await store.save({ delivery: other }, false, "user-example");
    expect((await store.read("profile-default"))?.delivery).toEqual(delivery);
    expect((await store.read("user-example"))?.delivery).toEqual(other);
    expect(await store.read("user-new")).toBeNull();
    expect(await store.readLegacy()).toBeNull();
    const document = JSON.parse(await readFile(path.join(root, ".guanzizai/first-run.json"), "utf8"));
    expect(document.campus).toBe(delivery.campus);
    expect(document.approver).toBe(delivery.approver);
  });
  it("旧版首次配置可迁移且保留默认值", async () => {
    const { root, store } = await setup();
    await mkdir(path.join(root, ".guanzizai"));
    await writeFile(path.join(root, ".guanzizai/first-run.json"), JSON.stringify(delivery));
    expect(await store.read()).toBeNull();
    expect(await store.readLegacy()).toEqual(delivery);
    await store.save({ delivery }, true);
    expect((await store.read())?.delivery).toEqual(delivery);
    expect(await store.readLegacy()).toBeNull();
  });
  it("旧版单用户设置升级时保留原用户并隔离新用户", async () => {
    const { root, store } = await setup();
    await mkdir(path.join(root, ".guanzizai"));
    await writeFile(path.join(root, ".guanzizai/first-run.json"), JSON.stringify({ ...delivery, settingsVersion: 1, presetId: "general" }));
    await store.save({ delivery: { ...delivery, campus: "普陀校区" } }, false, "user-example");
    expect((await store.read("profile-default"))?.delivery).toEqual(delivery);
    expect((await store.read("user-example"))?.delivery.campus).toBe("普陀校区");
  });
  it("遇到损坏的设置文件不会覆盖原内容", async () => {
    const { root, store } = await setup();
    const folder = path.join(root, ".guanzizai");
    await mkdir(folder);
    const file = path.join(folder, "first-run.json");
    await writeFile(file, "invalid");
    await expect(store.save({ delivery }, true)).rejects.toThrow();
    expect(await readFile(file, "utf8")).toBe("invalid");
    await writeFile(file, JSON.stringify({ settingsVersion: 2, ...delivery }));
    await expect(store.save({ delivery })).rejects.toThrow();
    expect(JSON.parse(await readFile(file, "utf8")).settingsVersion).toBe(2);
  });
});

it("AI 和打印设置沿用原有文件与格式", async () => {
  const { root } = await setup();
  expect(await readAiSettings(root)).toBeNull();
  expect(await readPrintSettings(root)).toEqual({ printer: "" });
  await writeAiSettings(root, { backend: "api", model: "example", apiBaseUrl: "http://127.0.0.1:1234/v1/" });
  await writePrintSettings(root, "示例打印机");
  expect(await readAiSettings(root)).toEqual({ backend: "api", model: "example", apiBaseUrl: "http://127.0.0.1:1234/v1" });
  expect(JSON.parse(await readFile(path.join(root, ".guanzizai/print-settings.json"), "utf8"))).toEqual({ printer: "示例打印机" });
});
