import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ExpenseLine } from '../src/types';
import type { FormalModelState } from '../src/formal-model';
import { isWorkspaceMaterialPath } from './workspace-files';

type LinesDoc = { lines?: ExpenseLine[]; [key: string]: unknown };
type Remaps = { deletedExpenses?: string[]; deletedEvidence?: string[]; deletedMaterialPaths?: string[]; deletedFolders?: string[]; [key: string]: unknown };
async function readJson<T>(file: string, fallback: T): Promise<T> {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback; throw error; }
}
async function writeJson(file: string, value: unknown) {
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try { await fs.writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 }); await fs.rename(temp, file); }
  finally { await fs.rm(temp, { force: true }); }
}
/** No symlink under another receipt may point into a directory about to be deleted. */
async function assertNoExternalLinks(materialRoot: string, target: string) {
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (file === target || file.startsWith(`${target}${path.sep}`)) continue;
      if (entry.isSymbolicLink()) {
        const dest = path.resolve(path.dirname(file), await fs.readlink(file));
        if (dest === target || dest.startsWith(`${target}${path.sep}`)) throw new Error('其他票据集引用了本票据集的文件，请先处理共享材料');
        const resolved = await fs.realpath(file).catch(() => '');
        if (resolved === target || resolved.startsWith(`${target}${path.sep}`)) throw new Error('其他票据集引用了本票据集的文件，请先处理共享材料');
      } else if (entry.isDirectory()) await walk(file);
    }
  };
  await walk(materialRoot);
}
export async function deleteReceiptSet(root: string, id: string) {
  if (!id || id.length > 200) throw new Error('票据集标识无效');
  const data = path.join(root, 'data');
  const linesPath = path.join(data, 'receipt-lines.json');
  const modelPath = path.join(data, 'reimbursement-model.json');
  const removedPath = path.join(data, 'receipt-removed-ids.json');
  const remapPath = path.join(data, 'expense-set-remaps.json');
  const metaPath = path.join(data, 'receipt-meta.json');
  const linesDoc = await readJson<LinesDoc>(linesPath, {});
  const model = await readJson<FormalModelState | null>(modelPath, null);
  const line = linesDoc.lines?.find((item) => item.id === id);
  if (!line) throw new Error('票据集不存在或已删除');
  const modelLine = model?.sets?.find((item) => item.id === id);
  if (line.status !== 'active' || (modelLine && modelLine.status !== 'active')) {
    throw new Error('只有进行中的票据集可以删除，请先将票据集还原到进行中');
  }
  const folder = line.folder;
  const parts = typeof folder === 'string' ? folder.split('/') : [];
  if (parts.length < 3 || parts[0] !== '01_报销材料' || parts.some((p) => !p || p === '.' || p === '..') || folder.includes('\\')) throw new Error('票据集目录无效，无法删除');
  const target = path.resolve(root, folder);
  if (!await isWorkspaceMaterialPath(root, target)) throw new Error('票据集目录不属于当前工作空间');
  const stat = await fs.lstat(target).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new Error('票据集目录不是普通目录');
  const allLines = [...(linesDoc.lines ?? []), ...(model?.sets ?? [])];
  if (allLines.some((other) => other.id !== id && typeof other.folder === 'string' && (other.folder === folder || other.folder.startsWith(`${folder}/`) || folder.startsWith(`${other.folder}/`)))) throw new Error('票据集目录与其他票据集重叠，无法安全删除');
  const expIds = new Set((model?.expenses ?? []).filter((e) => e.setId === id).map((e) => e.id));
  const evIds = new Set((model?.evidence ?? []).filter((e) => e.path.startsWith(`${folder}/`)).map((e) => e.id));
  if ((model?.links ?? []).some((link) => evIds.has(link.evidenceId) && !expIds.has(link.expenseId))) throw new Error('其他票据集关联了本票据集的材料，请先处理共享材料');
  if (stat) await assertNoExternalLinks(path.join(root, '01_报销材料'), target);
  const removed = await readJson<Record<string, string | null>>(removedPath, {});
  const remaps = await readJson<Remaps>(remapPath, {});
  const meta = await readJson<{ metadata?: Record<string, unknown> }>(metaPath, {});
  const nextLines = { ...linesDoc, lines: (linesDoc.lines ?? []).filter((item) => item.id !== id) };
  const nextModel = model && { ...model, sets: model.sets.filter((item) => item.id !== id), removedSetIds: [...new Set([...(model.removedSetIds ?? []), id])], expenses: model.expenses.filter((e) => !expIds.has(e.id)), evidence: model.evidence.filter((e) => !evIds.has(e.id)), links: model.links.filter((l) => !expIds.has(l.expenseId) && !evIds.has(l.evidenceId)), requirementOverrides: Object.fromEntries(Object.entries(model.requirementOverrides ?? {}).filter(([key]) => !key.startsWith(`${id}:`))), batches: (model.batches ?? []).map((b) => ({ ...b, receiptPaths: b.receiptPaths.filter((p) => !p.startsWith(`${folder}/`)) })) };
  const nextMeta = { ...meta, metadata: Object.fromEntries(Object.entries(meta.metadata ?? {}).filter(([key]) => !key.startsWith(`${folder}/`))) };
  const nextRemaps = { ...remaps, deletedFolders: [...new Set([...(remaps.deletedFolders ?? []), folder])], deletedMaterialPaths: [...new Set([...(remaps.deletedMaterialPaths ?? []), ...Object.keys(meta.metadata ?? {}).filter((p) => p.startsWith(`${folder}/`))])], deletedExpenses: [...new Set([...(remaps.deletedExpenses ?? []), ...expIds])], deletedEvidence: [...new Set([...(remaps.deletedEvidence ?? []), ...evIds])] };
  const snapshots = await Promise.all([removedPath, remapPath, modelPath, linesPath, metaPath, path.join(data, 'receipt-lines.backup.json'), path.join(data, 'receipt-meta.backup.json')].map(async (file) => ({ file, content: await fs.readFile(file).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; }) })));
  const staging = path.join(path.dirname(target), `.receipt-delete-${randomUUID()}`);
  if (stat) await fs.rename(target, staging);
  try {
    await writeJson(removedPath, { ...removed, [id]: null });
    await writeJson(remapPath, nextRemaps);
    if (nextModel) await writeJson(modelPath, nextModel);
    await writeJson(linesPath, nextLines);
    await writeJson(metaPath, nextMeta);
    await writeJson(path.join(data, 'receipt-lines.backup.json'), nextLines);
    await writeJson(path.join(data, 'receipt-meta.backup.json'), nextMeta);
  } catch (error) {
    for (const snapshot of snapshots) {
      if (snapshot.content === null) await fs.rm(snapshot.file, { force: true });
      else await fs.writeFile(snapshot.file, snapshot.content);
    }
    if (stat) await fs.rename(staging, target);
    throw error;
  }
  if (stat) {
    try { await fs.rm(staging, { recursive: true, force: false }); }
    catch { throw new Error('票据集记录已移除，但材料清理未完成，请联系管理员检查本地隐藏目录'); }
  }
  return { id, folder };
}
