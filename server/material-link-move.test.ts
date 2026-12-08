import { describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { mkdtemp, mkdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { moveMaterialFolder } from './material-link-move';
describe.skipIf(process.platform === 'win32')('移动票据集维护材料引用', () => {
  it('还原时同时维护外部引用、集内引用与指向本集的引用，反向移动亦可恢复', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'receipt-link-'));
    try {
      const base = path.join(root, '01_报销材料');
      const src = path.join(base, '20_待提交', '2026-10_单');
      const dst = path.join(base, '10_办理中', '2026', '2026-10_单');
      const history = path.join(base, '90_已归档', '2026', '历史');
      const other = path.join(base, '10_办理中', '2026', '其他');
      for (const p of [src, path.dirname(dst), history, other]) await mkdir(p, { recursive: true });
      const origin = path.join(history, '费用.png'); await writeFile(origin, 'historical');
      await writeFile(path.join(src, '原件.pdf'), 'invoice');
      await symlink(path.relative(src, origin), path.join(src, '费用链接.png'));
      await symlink('原件.pdf', path.join(src, '本集链接.pdf'));
      await symlink(path.relative(other, path.join(src, '原件.pdf')), path.join(other, '外部引用.pdf'));
      await moveMaterialFolder(root, src, dst);
      expect(await readFile(path.join(dst, '费用链接.png'), 'utf8')).toBe('historical');
      expect(await readFile(path.join(dst, '本集链接.pdf'), 'utf8')).toBe('invoice');
      expect(await readFile(path.join(other, '外部引用.pdf'), 'utf8')).toBe('invoice');
      expect(await readlink(path.join(dst, '本集链接.pdf'))).toBe('原件.pdf');
      await moveMaterialFolder(root, dst, src);
      expect(await readFile(path.join(src, '费用链接.png'), 'utf8')).toBe('historical');
      expect(await readFile(path.join(other, '外部引用.pdf'), 'utf8')).toBe('invoice');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('链接重写失败时回滚已改链接和目录', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'receipt-link-rollback-'));
    try {
      const base = path.join(root, '01_报销材料');
      const src = path.join(base, 'old', 'set'); const dst = path.join(base, 'new', 'year', 'set');
      const other = path.join(base, 'shared');
      for (const dir of [src, path.dirname(dst), other]) await mkdir(dir, { recursive: true });
      await writeFile(path.join(other, 'a'), 'a'); await writeFile(path.join(other, 'b'), 'b');
      await symlink(path.relative(src, path.join(other, 'a')), path.join(src, 'link-a'));
      await symlink(path.relative(src, path.join(other, 'b')), path.join(src, 'link-b'));
      const original = fs.symlink.bind(fs); let calls = 0;
      const spy = vi.spyOn(fs, 'symlink').mockImplementation(async (...args) => {
        calls += 1;
        if (calls === 2) throw new Error('模拟失败');
        return original(...args);
      });
      try { await expect(moveMaterialFolder(root, src, dst)).rejects.toThrow('模拟失败'); }
      finally { spy.mockRestore(); }
      expect(await readFile(path.join(src, 'link-a'), 'utf8')).toBe('a');
      expect(await readFile(path.join(src, 'link-b'), 'utf8')).toBe('b');
      await expect(fs.stat(dst)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
