import { afterEach, expect, it, vi } from "vitest";
import { installFetchTracing } from "./console-log";
import { setTraceSink, trace } from "./trace";

afterEach(() => { setTraceSink(undefined); vi.unstubAllGlobals(); });

it("前端异常只上传固定类别并限速，不上传错误内容", () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  const fakeWindow = { fetch: fetchMock, addEventListener: vi.fn(), location: { href: "http://localhost/", origin: "http://localhost" } };
  vi.stubGlobal("window", fakeWindow);
  installFetchTracing();
  for (let index = 0; index < 12; index++) trace({ scope: "ui", level: "error", event: "render-error", detail: "private error" });
  trace({ scope: "ui", level: "error", event: "private event" });
  expect(fetchMock).toHaveBeenCalledTimes(10);
  for (const [url, options] of fetchMock.mock.calls) {
    expect(url).toBe("/api/client-log");
    expect(JSON.parse(options.body)).toEqual({ event: "render-error" });
  }
});
