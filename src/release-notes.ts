/** 正式包不展示尚未发布的开发记录；版本历史保留原样。 */
export function visibleReleaseNotes(markdown: string, development: boolean) {
  const content = markdown.replace(/^# 版本说明\s*/, "");
  return development ? content : content.replace(/^## (?:v\d+\.\d+\.\d+ · )?未发布（开发中）[ \t]*\r?\n[\s\S]*?(?=^## |$(?![\s\S]))/m, "");
}
