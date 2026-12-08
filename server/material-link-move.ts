import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

function isWithin(parent: string, item: string): boolean {
  const rel = path.relative(parent, item);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}
function remap(item: string, source: string, target: string): string {
  return isWithin(source, item) ? path.join(target, path.relative(source, item)) : item;
}
async function replaceLink(link: string, value: string, type: "file" | "dir"): Promise<void> {
  const temp = path.join(path.dirname(link), `.receipt-link-${randomUUID()}`);
  try { await fs.symlink(value, temp, type); await fs.rename(temp, link); }
  finally { await fs.rm(temp, { force: true }).catch(() => undefined); }
}

/** 移动票据集时同时维护集内相对引用及其他票据集指向它的引用。只扫描当前工作区材料目录，不跟随目录链接。 */
export async function moveMaterialFolder(root: string, source: string, target: string): Promise<void> {
  const materialRoot = path.resolve(root, '01_报销材料');
  source = path.resolve(source); target = path.resolve(target);
  if (!isWithin(materialRoot, source) || !isWithin(materialRoot, target) || source === materialRoot || target === materialRoot || isWithin(source, target)) throw new Error('无效的材料目录移动');
  const changes: Array<{ to: string; oldValue: string; newValue: string; type: "file" | "dir" }> = [];
  const scan = async (directory: string): Promise<void> => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const current = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        const oldValue = await fs.readlink(current);
        const linkAfter = remap(current, source, target);
        const targetBefore = path.resolve(path.dirname(current), oldValue);
        const targetAfter = remap(targetBefore, source, target);
        if (linkAfter === current && targetAfter === targetBefore) continue;
        const newValue = path.isAbsolute(oldValue) ? targetAfter : (path.relative(path.dirname(linkAfter), targetAfter) || '.');
        if (newValue !== oldValue) {
          const linkType = await fs.stat(current).then((stat) => stat.isDirectory() ? "dir" as const : "file" as const).catch(() => "file" as const);
          changes.push({ to: linkAfter, oldValue, newValue, type: linkType });
        }
      } else if (entry.isDirectory()) await scan(current);
    }
  };
  await scan(materialRoot);
  await fs.rename(source, target);
  const applied: typeof changes = [];
  try {
    for (const change of changes) {
      if (await fs.readlink(change.to) !== change.oldValue) throw new Error("材料引用在移动期间发生变化，请重试");
      await replaceLink(change.to, change.newValue, change.type); applied.push(change);
    }
  } catch (error) {
    const failures: unknown[] = [];
    for (const change of applied.reverse()) await replaceLink(change.to, change.oldValue, change.type).catch((e) => failures.push(e));
    await fs.rename(target, source).catch((e) => failures.push(e));
    if (failures.length) throw new AggregateError([error, ...failures], '移动失败且自动回滚不完整，请检查材料目录');
    throw error;
  }
}
