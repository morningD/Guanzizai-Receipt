import { afterEach, expect, it, vi } from "vitest";
import { startVisibleSync } from "./visible-sync";

afterEach(() => vi.useRealTimers());

it("后台停止周期同步，返回前台立即同步，清理后不再运行", async () => {
  vi.useFakeTimers();
  const target = new EventTarget() as EventTarget & { visibilityState: DocumentVisibilityState };
  target.visibilityState = "visible";
  const sync = vi.fn(async () => {});
  const stop = startVisibleSync(target as unknown as Document, sync);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(sync).toHaveBeenCalledTimes(1);
  target.visibilityState = "hidden";
  await vi.advanceTimersByTimeAsync(90_000);
  expect(sync).toHaveBeenCalledTimes(1);
  target.visibilityState = "visible";
  target.dispatchEvent(new Event("visibilitychange"));
  await vi.runAllTicks();
  expect(sync).toHaveBeenCalledTimes(2);
  stop();
  await vi.advanceTimersByTimeAsync(60_000);
  target.dispatchEvent(new Event("visibilitychange"));
  expect(sync).toHaveBeenCalledTimes(2);
});

it("请求执行中返回前台时不并发，并在完成后补同步", async () => {
  vi.useFakeTimers();
  const target = new EventTarget() as EventTarget & { visibilityState: DocumentVisibilityState };
  target.visibilityState = "visible";
  let finish!: () => void;
  const sync = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; })).mockResolvedValue(undefined);
  const stop = startVisibleSync(target as unknown as Document, sync);
  await vi.advanceTimersByTimeAsync(30_000);
  target.visibilityState = "hidden";
  target.dispatchEvent(new Event("visibilitychange"));
  target.visibilityState = "visible";
  target.dispatchEvent(new Event("visibilitychange"));
  expect(sync).toHaveBeenCalledTimes(1);
  finish();
  await Promise.resolve();
  await Promise.resolve();
  expect(sync).toHaveBeenCalledTimes(2);
  stop();
});
