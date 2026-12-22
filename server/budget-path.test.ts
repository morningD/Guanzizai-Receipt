import { describe, expect, it } from "vitest";
import { budgetFilename } from "./budget-path";

describe("预算项目文件名", () => {
  it("保留子项目的完整编号且不产生子目录", () => {
    expect(budgetFilename("EXAMPLE-PROJECT/001")).toBe("EXAMPLE-PROJECT%2F001.json");
    expect(budgetFilename("EXAMPLE-PROJECT")).toBe("EXAMPLE-PROJECT.json");
    expect(budgetFilename("项目!'()")).toBe("%E9%A1%B9%E7%9B%AE%21%27%28%29.json");
    expect(budgetFilename("../other")).toBe("..%2Fother.json");
  });
  it("拒绝空值、控制字符和过长的编号", () => {
    for (const id of ["", "..", "x\n", "a".repeat(241)]) expect(() => budgetFilename(id)).toThrow();
  });
});
