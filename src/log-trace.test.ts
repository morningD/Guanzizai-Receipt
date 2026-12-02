import { expect, it } from "vitest";
import { buildTraceTree } from "./log-trace";

it("合并同一步骤事件，按父子关系组织并标明缺失的上级", () => {
  const line = (spanId: string, parentSpanId = "", event = "started") => JSON.stringify({ scope: "classify", event, spanId, parentSpanId });
  const [root, orphan] = buildTraceTree([
    line("1111111111111111"), line("2222222222222222", "1111111111111111"),
    line("1111111111111111", "", "completed"), line("3333333333333333", "4444444444444444"),
  ]);
  expect(root.entries).toHaveLength(2);
  expect(root.children[0].id).toBe("2222222222222222");
  expect(orphan.missingParent).toBe(true);
});

it("损坏的循环关系不会导致无限递归", () => {
  const lines = [JSON.stringify({ spanId: "1111111111111111", parentSpanId: "2222222222222222" }), JSON.stringify({ spanId: "2222222222222222", parentSpanId: "1111111111111111" })];
  expect(buildTraceTree(lines).every((node) => node.missingParent)).toBe(true);
});
