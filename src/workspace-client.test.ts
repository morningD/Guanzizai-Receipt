import { afterEach, describe, expect, it, vi } from "vitest";
import { workspaceIdFromUrl, workspacePath, workspaceStorageKey } from "./workspace-client";

describe("窗口工作空间", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

  it("验证用户标识，并为缓存和材料路径设置用户范围", () => {
    expect(workspaceIdFromUrl("http://localhost/?workspace=user-a")).toBe("user-a");
    expect(workspaceIdFromUrl("http://localhost/")).toBeNull();
    expect(() => workspaceIdFromUrl("http://localhost/?workspace=../user-b")).toThrow();
    expect(() => workspaceIdFromUrl("http://localhost/?workspace=user-a&workspace=user-b")).toThrow();
    expect(workspaceStorageKey("cache", "user-a")).not.toBe(workspaceStorageKey("cache", "user-b"));
    expect(workspaceStorageKey("cache", null)).toBe("cache");
    expect(workspacePath("/materials/材料.pdf", "user-a")).toBe("/workspace/user-a/materials/材料.pdf");
    expect(workspacePath("/api/preview?path=x", "user-b")).toBe("/workspace/user-b/api/preview?path=x");
    expect(workspacePath("/api/workspaces", "user-a")).toBe("/api/workspaces");
    expect(workspacePath("/api/app-update", "user-a")).toBe("/api/app-update");
    expect(workspacePath("//example.com/api/test", "user-a")).toBe("//example.com/api/test");
  });

  it("改写本机请求，保留请求方法和正文，外部及设备级请求不改写", async () => {
    const sent = vi.fn<typeof fetch>(async (_input, _init) => new Response("ok"));
    const fakeWindow = { location: new URL("http://localhost/?workspace=user-a"), fetch: sent, addEventListener: vi.fn() };
    vi.stubGlobal("window", fakeWindow);
    const { installWorkspaceFetch } = await import("./workspace-client");
    installWorkspaceFetch();
    await fakeWindow.fetch("/api/model-state", { method: "PUT", body: "fixture" });
    expect(String(sent.mock.calls[0][0])).toBe("http://localhost/workspace/user-a/api/model-state");
    expect(sent.mock.calls[0][1]).toMatchObject({ method: "PUT", body: "fixture" });
    await fakeWindow.fetch(new Request("http://localhost/api/receipt-meta", { method: "PUT", body: "metadata" }));
    const forwarded = sent.mock.calls[1][0] as Request;
    expect(forwarded.url).toBe("http://localhost/workspace/user-a/api/receipt-meta");
    expect(forwarded.method).toBe("PUT");
    expect(await forwarded.text()).toBe("metadata");
    await fakeWindow.fetch("https://example.com/api/example");
    expect(sent.mock.calls[2][0]).toBe("https://example.com/api/example");
    await fakeWindow.fetch("/api/workspaces");
    expect(sent.mock.calls[3][0]).toBe("/api/workspaces");
  });

  it("旧地址自动显示别名，但 API 和本地缓存仍使用稳定 ID", async () => {
    const history = { state: null, replaceState: vi.fn() };
    const fakeWindow = { location: new URL("http://localhost/?workspace=user-owner"), history };
    const fakeFetch = vi.fn(async () => new Response(JSON.stringify({ initialized: true, profiles: [{ id: "user-owner", alias: "zhangxiaoming" }] }), { status: 200 }));
    vi.stubGlobal("window", fakeWindow);
    vi.stubGlobal("fetch", fakeFetch);
    const client = await import("./workspace-client");
    await client.resolveWorkspaceIdentity();
    expect(client.currentWorkspaceId).toBe("user-owner");
    expect(history.replaceState).toHaveBeenCalledWith(null, "", "http://localhost/?workspace=zhangxiaoming");
    expect(client.workspacePath("/api/model-state")).toBe("/workspace/user-owner/api/model-state");
    expect(client.workspaceStorageKey("cache")).toContain("user-owner");
  });

  it("删除用户时只清理该用户的浏览器缓存", async () => {
    const makeStorage = () => {
      const entries = new Map([["cache:workspace:user-a", "a"], ["cache:workspace:user-b", "b"], ["device", "shared"]]);
      return { get length() { return entries.size; }, key: (index: number) => [...entries.keys()][index] ?? null, removeItem: (key: string) => { entries.delete(key); }, entries };
    };
    const localStorage = makeStorage(), sessionStorage = makeStorage();
    vi.stubGlobal("window", { location: new URL("http://localhost/"), localStorage, sessionStorage });
    const client = await import("./workspace-client");
    client.purgeWorkspaceBrowserCache("user-a");
    expect([...localStorage.entries.keys()]).toEqual(["cache:workspace:user-b", "device"]);
    expect([...sessionStorage.entries.keys()]).toEqual(["cache:workspace:user-b", "device"]);
  });
});
