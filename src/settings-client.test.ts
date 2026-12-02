import { afterEach, describe, expect, it, vi } from "vitest";
import { loadSettings } from "./settings-client";

const legacy = { campus: "闵行校区" as const, approver: "00000000/示例", printByFinance: true };
const saved = { version: 1, presetId: "general", delivery: { campus: "普陀校区", approver: "00000001/示例", printByFinance: false } };
afterEach(() => vi.unstubAllGlobals());

describe("旧投递设置迁移", () => {
  it("已有服务端设置优先于浏览器旧值", async () => {
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(legacy) });
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ settings: saved }) });
    vi.stubGlobal("fetch", fetch);
    expect(await loadSettings()).toEqual(saved);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("缺少服务端设置时迁移浏览器值并尊重并发写入", async () => {
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(legacy) });
    const fetch = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ settings: null }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ settings: saved }) });
    vi.stubGlobal("fetch", fetch);
    expect(await loadSettings()).toEqual(saved);
    const request = JSON.parse(fetch.mock.calls[1][1].body);
    expect(request.onlyIfMissing).toBe(true);
    expect(request.settings.delivery).toEqual(legacy);
  });
  it("无浏览器旧值时使用首次配置", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null });
    const fetch = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ settings: null }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ settings: { ...saved, delivery: legacy } }) });
    vi.stubGlobal("fetch", fetch);
    expect((await loadSettings("profile-default", legacy))?.delivery).toEqual(legacy);
  });
  it("从设置入口访问时也能迁移服务器上的首次配置", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null });
    const fetch = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ settings: null, firstRunDelivery: legacy }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ settings: { ...saved, delivery: legacy } }) });
    vi.stubGlobal("fetch", fetch);
    expect((await loadSettings())?.delivery).toEqual(legacy);
  });
  it("旧浏览器记录迁移后不会应用到另一个空数据目录", async () => {
    const storage = new Map<string, string>([["guanzizai:last-delivery:v2", JSON.stringify(legacy)]]);
    vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) });
    const fetch = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ settings: null }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ settings: { ...saved, delivery: legacy } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ settings: null }) });
    vi.stubGlobal("fetch", fetch);
    expect((await loadSettings())?.delivery).toEqual(legacy);
    expect(await loadSettings()).toBeNull();
  });
});
