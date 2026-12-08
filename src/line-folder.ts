/** 同名票据集必须有独立目录，避免材料和财务状态交叉。 */
export function uniqueLineFolder(base: string, occupied: Iterable<string>): string {
  const paths = [...occupied];
  const exists = (candidate: string) => paths.some((path) => path === candidate || path.startsWith(`${candidate}/`));
  if (!exists(base)) return base;
  let index = 2;
  while (exists(`${base}-${index}`)) index += 1;
  return `${base}-${index}`;
}
