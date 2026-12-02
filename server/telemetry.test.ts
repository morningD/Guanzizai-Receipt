import { context, trace } from "@opentelemetry/api";
import { expect, it, vi } from "vitest";
import { beginLocalSpan, currentSpanIds, withLocalSpan } from "./telemetry";

it("步骤结束记录异常不会改变业务成功结果", async () => {
  const result = await withLocalSpan("receipt.classification", async () => {
    const span = trace.getSpan(context.active());
    expect(span).toBeDefined();
    vi.spyOn(span!, "end").mockImplementation(() => { throw new Error("模拟遥测故障"); });
    return "业务成功";
  }, () => { throw new Error("模拟日志故障"); });
  expect(result).toBe("业务成功");
});

it("业务异常仍按原样抛出，不因遥测失败而重复执行", async () => {
  const failure = new Error("原始业务异常");
  const run = vi.fn(async () => { throw failure; });
  await expect(withLocalSpan("receipt.classification", run, () => { throw new Error("日志故障"); })).rejects.toBe(failure);
  expect(run).toHaveBeenCalledOnce();
});

it("后台步骤在父请求结束后保留关联，只结束一次且不影响业务", async () => {
  const ended = vi.fn(() => { throw new Error("模拟日志故障"); });
  let parent = "";
  let result!: Promise<string>;
  withLocalSpan("receipt.http.request", () => {
    parent = trace.getSpan(context.active())!.spanContext().spanId;
    const task = beginLocalSpan("receipt.online-submit", ended);
    result = task.run(() => new Promise<string>((resolve) => setTimeout(() => {
      expect(currentSpanIds()).toMatchObject({ parentSpanId: parent });
      task.end(true);
      task.end(true);
      resolve("业务完成");
    }, 5)));
  });
  expect(await result).toBe("业务完成");
  expect(ended).toHaveBeenCalledOnce();
  expect(ended).toHaveBeenCalledWith(expect.objectContaining({ failed: true, durationMs: expect.any(Number) }));
});
