import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLocalMaterialsMiddleware } from './local-materials';
import { deleteReceiptSet } from './delete-receipt-set';

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'receipt-delete-'));
  const folder = '01_报销材料/10_办理中/2026/测试';
  const other = '01_报销材料/10_办理中/2026/其他';
  await Promise.all([mkdir(path.join(root, folder), { recursive: true }), mkdir(path.join(root, other), { recursive: true }), mkdir(path.join(root, 'data'), { recursive: true })]);
  const line = { id: 'line-a', title: '测试', folder, status: 'active', kind: '日常', requirements: [] };
  const lineB = { id: 'line-b', title: '其他', folder: other, status: 'active', kind: '日常', requirements: [] };
  const model = { schemaVersion: 2, migrated: true, sets: [line, lineB], expenses: [{ id: 'expense-a', setId: 'line-a', currency: 'CNY' }], evidence: [{ id: 'evidence-a', path: `${folder}/发票.pdf`, typeId: 'invoice', extracted: {} }], links: [{ evidenceId: 'evidence-a', expenseId: 'expense-a', role: 'primary' }], requirementOverrides: { 'line-a:invoice': true }, batches: [], exchangeRates: [] };
  const lines = { lines: [line, lineB] };
  await writeFile(path.join(root, folder, '发票.pdf'), 'invoice');
  await writeFile(path.join(root, other, '保留.pdf'), 'keep');
  await writeFile(path.join(root, 'data/receipt-lines.json'), JSON.stringify(lines));
  await writeFile(path.join(root, 'data/reimbursement-model.json'), JSON.stringify(model));
  await writeFile(path.join(root, 'data/receipt-meta.json'), JSON.stringify({ metadata: { [`${folder}/发票.pdf`]: { amount: 42 }, [`${other}/保留.pdf`]: { amount: 9 } } }));
  return { root, folder, other, line, model, lines };
}

describe('删除票据集', () => {
  it('删除目录、记录和关联，旧窗口写入不能恢复', async () => {
    const f = await fixture();
    const middleware = createLocalMaterialsMiddleware({ experimentalWorkspaceRoot: f.root, experimentalWorkspaceProfileId: 'user-test', experimentalCredentialNamespace: 'test' });
    const server = createServer((req, res) => { void middleware(req, res, () => res.writeHead(404).end()); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      const deleted = await fetch(`${base}/api/delete-receipt-set`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'line-a' }) });
      expect(deleted.status).toBe(200);
      await expect(readFile(path.join(f.root, f.folder, '发票.pdf'))).rejects.toThrow();
      expect(await readFile(path.join(f.root, f.other, '保留.pdf'), 'utf8')).toBe('keep');
      for (const [url, body] of [['receipt-lines', f.lines], ['model-state', f.model], ['receipt-meta', { metadata: { [`${f.folder}/发票.pdf`]: { amount: 42 } } }]] as const) {
        expect((await fetch(`${base}/api/${url}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).ok).toBe(true);
      }
      const lines = await (await fetch(`${base}/api/receipt-lines`)).json();
      const model = (await (await fetch(`${base}/api/model-state`)).json()).model;
      const meta = await (await fetch(`${base}/api/receipt-meta`)).json();
      expect(lines.lines.map((x: { id: string }) => x.id)).toEqual(['line-b']);
      expect(lines.removedIds).toContain('line-a');
      expect(model.sets.map((x: { id: string }) => x.id)).toEqual(['line-b']);
      expect(model.expenses).toEqual([]); expect(model.evidence).toEqual([]); expect(model.links).toEqual([]);
      expect(meta.metadata[`${f.folder}/发票.pdf`]).toBeUndefined();
    } finally { await new Promise<void>((resolve) => server.close(() => resolve())); middleware.stopTimers(); await middleware.flushLogs(); await rm(f.root, { recursive: true, force: true }); }
  });
  it.each([['submitted', 'submitted'], ['archived', 'archived'], ['active', 'submitted'], ['active', 'archived'], ['submitted', 'active']])('票据集或模型状态为 %s / %s 时拒绝删除', async (lineStatus, modelStatus) => {
    const f = await fixture();
    try {
      await writeFile(path.join(f.root, 'data/receipt-lines.json'), JSON.stringify({ lines: [{ ...f.line, status: lineStatus }] }));
      await writeFile(path.join(f.root, 'data/reimbursement-model.json'), JSON.stringify({ ...f.model, sets: f.model.sets.map((line) => line.id === 'line-a' ? { ...line, status: modelStatus } : line) }));
      await expect(deleteReceiptSet(f.root, 'line-a')).rejects.toThrow('请先将票据集还原到进行中');
      expect(await readFile(path.join(f.root, f.folder, '发票.pdf'), 'utf8')).toBe('invoice');
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });
  it('其他票据集引用其文件时拒绝删除', async () => {
    const f = await fixture();
    try {
      await symlink(path.relative(path.join(f.root, f.other), path.join(f.root, f.folder, '发票.pdf')), path.join(f.root, f.other, '共享.pdf'));
      await expect(deleteReceiptSet(f.root, 'line-a')).rejects.toThrow('其他票据集引用');
      expect(await readFile(path.join(f.root, f.folder, '发票.pdf'), 'utf8')).toBe('invoice');
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });
  it('禁止删除超出材料空间或与其他票据集重叠的目录', async () => {
    const f = await fixture();
    try {
      await writeFile(path.join(f.root, 'data/receipt-lines.json'), JSON.stringify({ lines: [{ ...f.line, folder: '../data' }] }));
      await expect(deleteReceiptSet(f.root, 'line-a')).rejects.toThrow('目录无效');
      await writeFile(path.join(f.root, 'data/receipt-lines.json'), JSON.stringify({ lines: [f.line, { ...f.line, id: 'other' }] }));
      await expect(deleteReceiptSet(f.root, 'line-a')).rejects.toThrow('目录与其他票据集重叠');
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });
});
