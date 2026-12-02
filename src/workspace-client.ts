/** 浏览器窗口的工作空间在页面加载时确定；切换用户必须重新加载页面。 */
export function workspaceIdFromUrl(url: string): string | null {
  const parsed = new URL(url);
  if (!parsed.searchParams.has("workspace")) return null;
  const values = parsed.searchParams.getAll("workspace");
  if (values.length !== 1 || !/^(?:profile-default|user-[a-z0-9-]{1,100}|[a-z0-9]{1,60}(?:~[1-9][0-9]*)?)$/.test(values[0])) throw new Error("无效的工作空间标识");
  return values[0];
}

export let currentWorkspaceId = typeof window === "undefined" ? null : workspaceIdFromUrl(window.location.href);

/** 浏览器地址使用别名，业务 API、缓存和凭据始终使用原有稳定 ID。 */
export async function resolveWorkspaceIdentity() {
  if (!currentWorkspaceId) return;
  let response = await fetch("/api/workspaces");
  if (!response.ok) throw new Error("无法读取用户目录");
  let catalog = await response.json() as { initialized?: boolean; profiles?: Array<{ id: string; alias?: string; state?: string }> };
  if (!catalog.initialized || !catalog.profiles) throw new Error("工作空间尚未初始化");
  const candidate = catalog.profiles.find((item) => item.id === currentWorkspaceId || item.alias === currentWorkspaceId);
  if (!candidate) { window.location.replace("/"); throw new Error("用户已移除，正在返回用户列表"); }
  if (candidate.state === "deleting") { window.location.replace("/"); throw new Error("用户正在移入回收站"); }
  if (catalog.profiles.some((item) => !item.alias)) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const assign = await fetch("/api/workspaces", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "assign-aliases", profileId: candidate.id }) });
      if (assign.ok) break;
      if (assign.status !== 409 || attempt === 4) throw new Error("无法初始化用户地址，请刷新重试");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    response = await fetch("/api/workspaces");
    if (!response.ok) throw new Error("无法读取用户目录");
    catalog = await response.json() as typeof catalog;
  }
  const profile = catalog.profiles?.find((item) => item.id === candidate.id);
  if (!profile) throw new Error("用户不存在");
  currentWorkspaceId = profile.id;
  if (profile.alias) {
    const target = new URL(window.location.href);
    target.searchParams.set("workspace", profile.alias);
    window.history.replaceState(window.history.state, "", target.href);
  }
}
const deviceRoutes = new Set(["/api/workspaces", "/api/data-library", "/api/app-update"]);

export function workspacePath(input: string, workspaceId = currentWorkspaceId): string {
  if (!workspaceId || !input.startsWith("/") || input.startsWith("//")) return input;
  const path = input.split("?", 1)[0].split("#", 1)[0];
  if (deviceRoutes.has(path)) return input;
  if (!path.startsWith("/api/") && !path.startsWith("/materials/")) return input;
  return `/workspace/${workspaceId}${input}`;
}

export function workspaceStorageKey(key: string, workspaceId = currentWorkspaceId) {
  return workspaceId ? `${key}:workspace:${workspaceId}` : key;
}

/** 本地缓存不是票据原件；删除用户后移除其浏览器缓存，恢复时重新从工作空间读取。 */
export function purgeWorkspaceBrowserCache(profileId: string) {
  for (const kind of ["localStorage", "sessionStorage"] as const) {
    try {
      const storage = window[kind];
      const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter((key): key is string => Boolean(key?.endsWith(`:workspace:${profileId}`)));
      for (const key of keys) storage.removeItem(key);
    } catch { /* 浏览器可能禁用本地存储，不影响回收站操作。 */ }
  }
}

/** 仅改写本机 API 请求；直接用于图片和下载的 URL 必须调用 workspacePath。 */
export function installWorkspaceFetch() {
  if (!currentWorkspaceId) return;
  const original = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.href);
    if (url.origin !== window.location.origin) return original(input, init);
    const routed = workspacePath(`${url.pathname}${url.search}${url.hash}`);
    if (routed === `${url.pathname}${url.search}${url.hash}`) return original(input, init);
    const absolute = new URL(routed, window.location.origin);
    return input instanceof Request ? original(new Request(absolute, input), init) : original(absolute, init);
  };
  window.addEventListener("storage", (event) => {
    if (event.key !== "guanzizai-workspaces-changed") return;
    void original("/api/workspaces").then(async (response) => {
      if (!response.ok) return;
      const catalog = await response.json() as { profiles?: Array<{ id: string }> };
      if (!catalog.profiles?.some((profile) => profile.id === currentWorkspaceId)) {
        if (currentWorkspaceId) purgeWorkspaceBrowserCache(currentWorkspaceId);
        window.location.replace("/");
      }
    }).catch(() => undefined);
  });
}
