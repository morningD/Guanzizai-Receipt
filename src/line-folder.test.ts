import { describe, expect, it } from "vitest";
import { uniqueLineFolder } from "./line-folder";

describe("票据集目录", () => {
  it("同名票据集及已有材料目录不能共用路径", () => {
    const base = "材料/2026-12-08_日常票据";
    expect(uniqueLineFolder(base, [])).toBe(base);
    expect(uniqueLineFolder(base, [base, `${base}-2/发票.pdf`])).toBe(`${base}-3`);
    expect(uniqueLineFolder(base, [`${base}-2`])).toBe(base);
  });
});
