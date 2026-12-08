import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { it, expect } from 'vitest';
import { createLocalMaterialsMiddleware } from './local-materials';
import { unclassifiedMaterialPaths } from '../src/unclassified-materials';

it('复现实际扫描接口不提供分类字段，刷新时会误判已分类材料', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'receipt-refresh-repro-'));
  const folder = '01_报销材料/10_办理中/trip';
  await mkdir(path.join(root, folder), { recursive: true });
  await mkdir(path.join(root, 'data'), { recursive: true });
  const metadata: Record<string, object> = {};
  for (let i = 0; i < 7; i++) {
    const file = `${folder}/receipt-${i}.png`;
    await writeFile(path.join(root, file), `synthetic-${i}`);
    metadata[file] = { classifiedRequirementId: i === 0 ? 'hotel-payment' : 'transport-payment', amount: i === 0 ? 1145.9 : 1634.9 };
  }
  await writeFile(path.join(root, 'data/receipt-meta.json'), JSON.stringify({ metadata }));
  const middleware = createLocalMaterialsMiddleware({ experimentalWorkspaceRoot: root, experimentalWorkspaceProfileId: 'user-test', experimentalCredentialNamespace: 'replay' });
  const server = createServer((req, res) => { void middleware(req, res, () => res.writeHead(404).end()); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const materialsResponse = await fetch(`${base}/api/materials`);
    const metaResponse = await fetch(`${base}/api/receipt-meta`);
    expect(materialsResponse.status).toBe(200);
    expect(metaResponse.status).toBe(200);
    const files = await materialsResponse.json() as Array<{path:string;classifiedRequirementId?:string;classifiedWorkflowNodeId?:string}>;
    const { metadata: serverMeta } = await metaResponse.json();
    const oldCandidates = files.filter((record) => record.path.startsWith(`${folder}/`) && !record.classifiedWorkflowNodeId && !record.classifiedRequirementId);
    expect(oldCandidates).toHaveLength(7);
    expect(unclassifiedMaterialPaths(files, serverMeta, folder)).toEqual([]);
    const newPath = `${folder}/new.png`;
    await writeFile(path.join(root, newPath), 'new');
    const scanned = await (await fetch(`${base}/api/materials`)).json();
    expect(unclassifiedMaterialPaths(scanned, serverMeta, folder)).toEqual([newPath]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    middleware.stopTimers(); await middleware.flushLogs(); await rm(root, { recursive: true, force: true });
  }
});
