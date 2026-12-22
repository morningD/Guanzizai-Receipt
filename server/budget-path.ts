/** 完整项目号编码为单个安全文件名，不丢失子项目后缀。 */
export function budgetFilename(projectId: string): string {
  if (!projectId.trim() || projectId === "." || projectId === ".." || /[\x00-\x1f\x7f]/.test(projectId)) {
    throw new Error("无效的预算项目编号");
  }
  const encoded = encodeURIComponent(projectId).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  if (encoded.length > 240) throw new Error("预算项目编号过长");
  return `${encoded}.json`;
}
