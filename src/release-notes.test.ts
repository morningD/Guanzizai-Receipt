import { expect, it } from "vitest";
import { visibleReleaseNotes } from "./release-notes";

it("正式版隐藏未发布内容，开发版和历史版本保持完整", () => {
  const notes = "# 版本说明\n\n## 未发布（开发中）\n\n- 将来的变化\n\n## v0.1.1 · 2026-11-25\n\n- 已发布\n";
  expect(visibleReleaseNotes(notes, true)).toContain("将来的变化");
  const published = visibleReleaseNotes(notes, false);
  expect(published).not.toContain("将来的变化");
  expect(published).toContain("## v0.1.1 · 2026-11-25");
  expect(visibleReleaseNotes("# 版本说明\n\n## 未发布（开发中）\n- 还未发布\n", false)).not.toContain("还未发布");
  expect(visibleReleaseNotes("# 版本说明\n\n## v0.1.1 · 未发布（开发中）\n- 还未发布\n\n## v0.1.1 · 2026-11-25\n- 历史\n", false)).toContain("历史");
  expect(visibleReleaseNotes("# 版本说明\n\n## v0.1.1 · 未发布（开发中）\n- 还未发布\n", false)).not.toContain("还未发布");
});
