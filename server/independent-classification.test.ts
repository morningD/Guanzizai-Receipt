import { describe, it, expect } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLocalMaterialsMiddleware } from './local-materials';
import { writeAiSettings } from './settings';

it.each([false, true])('批量输入独立且局部失败不影响其他材料 (failure=%s)', async (failOne) => {
  const root = await mkdtemp(path.join(tmpdir(), 'receipt-independent-'));
  const folder = '01_报销材料/10_办理中/test';
  await mkdir(path.join(root, folder), { recursive: true });
  await mkdir(path.join(root, 'data'), { recursive: true });
  await writeAiSettings(root, { backend: 'api', apiBaseUrl: 'https://example.invalid/v1', model: 'test' });
  const files = Array.from({ length: 6 }, (_, i) => `${folder}/file-${i}.png`);
  for (let i = 0; i < files.length; i++) await writeFile(path.join(root, files[i]), `image-${i}`);
  const creds = { read: async () => 'test-key', save: async () => {}, has: async () => true, saveIfMissing: async () => false };
  const middleware = createLocalMaterialsMiddleware({ experimentalWorkspaceRoot: root, experimentalWorkspaceProfileId: 'user-test', experimentalCredentialNamespace: 'replay', experimentalCredentials: creds });
  const server = createServer((req, res) => { void middleware(req, res, () => res.writeHead(404).end()); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const originalFetch = globalThis.fetch;
  let active = 0, peak = 0, calls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).startsWith('https://example.invalid/')) return originalFetch(input, init);
    active++; peak = Math.max(peak, active); calls++;
    const request = JSON.parse(String(init?.body));
    const images = request.messages[0].content.filter((item: { type: string }) => item.type === 'image_url');
    expect(images).toHaveLength(1);
    const source = Buffer.from(images[0].image_url.url.split(',')[1], 'base64').toString();
    const amount = Number(source.split('-')[1]) + 100;
    await new Promise((resolve) => setTimeout(resolve, 10));
    active--;
    if (failOne && source === 'image-2') throw new Error('simulated unavailable');
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify([{ path: '材料-1', requirementId: 'hotel-payment', amount: String(amount), currency: 'CNY' }]) } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    const response = await fetch(`${base}/api/auto-classify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ folder, paths: files, backend: 'api', model: 'test', preferredRequirementId: 'hotel-payment', requirements: [{ id: 'hotel-payment', label: '住宿支付', hint: '住宿付款' }] }) });
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.failedCount).toBe(failOne ? 1 : 0); expect(data.assignments).toHaveLength(failOne ? 5 : 6);
    expect(calls).toBe(failOne ? 7 : 6); expect(peak).toBe(3);
    const meta = JSON.parse(await readFile(path.join(root, 'data/receipt-meta.json'), 'utf8')).metadata;
    for (const assignment of data.assignments) {
      const contents = await readFile(path.join(root, assignment.path), 'utf8');
      const expectedAmount = Number(contents.split('-')[1]) + 100;
      expect(Number(assignment.amount)).toBe(expectedAmount);
      expect(meta[assignment.path].amount).toBe(expectedAmount);
    }
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    middleware.stopTimers(); await middleware.flushLogs(); await rm(root, { recursive: true, force: true });
  }
});

it('字段仅来自当前图片；参考历史材料判断用途不能覆盖字段', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'receipt-context-')); const folder = '01_报销材料/10_办理中/test';
  await mkdir(path.join(root, folder), { recursive: true }); await mkdir(path.join(root, 'data'), { recursive: true });
  await writeAiSettings(root, { backend: 'api', apiBaseUrl: 'https://example.invalid/v1', model: 'test' });
  const p = `${folder}/payment.png`; await writeFile(path.join(root, p), 'synthetic');
  const creds = { read: async () => 'test-key', save: async () => {}, has: async () => true, saveIfMissing: async () => false };
  const middleware = createLocalMaterialsMiddleware({ experimentalWorkspaceRoot: root, experimentalWorkspaceProfileId: 'user-test', experimentalCredentialNamespace: 'replay', experimentalCredentials: creds });
  const server = createServer((req, res) => { void middleware(req, res, () => res.writeHead(404).end()); }); await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`; const originalFetch = globalThis.fetch;
  let visionCalls = 0, purposeCalls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).startsWith('https://example.invalid/')) return originalFetch(input, init);
    const message = JSON.parse(String(init?.body)).messages[0].content;
    let content: string;
    if (Array.isArray(message)) {
      visionCalls++; expect(message.filter((part: { type: string }) => part.type === 'image_url')).toHaveLength(1);
      expect(message[0].text).not.toContain('known-hotel-invoice');
      content = JSON.stringify([{ path: '材料-1', requirementId: 'transport-payment', amount: '1145.90', currency: 'CNY', reason: '支付截图' }]);
    } else {
      purposeCalls++; expect(message).toContain('known-hotel-invoice');
      content = JSON.stringify({ requirementId: 'hotel-payment', amount: '9999.00' });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    const response = await fetch(`${base}/api/auto-classify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ folder, paths: [p], backend: 'api', model: 'test', requirements: [
      { id: 'hotel-payment', label: '住宿支付', hint: '住宿付款' }, { id: 'transport-payment', label: '交通支付', hint: '交通付款' },
    ], contextMaterials: [{ path: `${folder}/invoice.pdf`, name: 'known-hotel-invoice', requirementId: 'hotel-payment', amount: 1146, currency: 'CNY' }] }) });
    expect(response.status).toBe(200); const body = await response.json();
    expect(body.assignments[0]).toMatchObject({ requirementId: 'hotel-payment', amount: '1145.90' });
    expect(visionCalls).toBe(1); expect(purposeCalls).toBe(1);
  } finally { globalThis.fetch = originalFetch; await new Promise<void>((resolve) => server.close(() => resolve())); middleware.stopTimers(); await middleware.flushLogs(); await rm(root, { recursive: true, force: true }); }
});

it('后台识别期间用户手动分类，任务完成时不能覆盖或改名', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'receipt-race-')); const folder = '01_报销材料/10_办理中/test';
  await mkdir(path.join(root, folder), { recursive: true }); await mkdir(path.join(root, 'data'), { recursive: true });
  await writeAiSettings(root, { backend: 'api', apiBaseUrl: 'https://example.invalid/v1', model: 'test' });
  const p = `${folder}/payment.png`; await writeFile(path.join(root, p), 'synthetic');
  const creds = { read: async () => 'test-key', save: async () => {}, has: async () => true, saveIfMissing: async () => false };
  const middleware = createLocalMaterialsMiddleware({ experimentalWorkspaceRoot: root, experimentalWorkspaceProfileId: 'user-test', experimentalCredentialNamespace: 'replay', experimentalCredentials: creds });
  const server = createServer((req, res) => { void middleware(req, res, () => res.writeHead(404).end()); }); await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`; const originalFetch = globalThis.fetch;
  let signalStart!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => { signalStart = resolve; }); const gate = new Promise<void>((resolve) => { release = resolve; });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).startsWith('https://example.invalid/')) return originalFetch(input, init);
    signalStart(); await gate;
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify([{ path: '材料-1', requirementId: 'transport-payment', amount: '1634.90', currency: 'CNY' }]) } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    const pending = fetch(`${base}/api/auto-classify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ folder, paths: [p], onlyUnclassified: true, backend: 'api', model: 'test', requirements: [
      { id: 'hotel-payment', label: '住宿支付', hint: '住宿付款' }, { id: 'transport-payment', label: '交通支付', hint: '交通付款' },
    ] }) });
    await started;
    const manual = await fetch(`${base}/api/manual-classification`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ folder, paths: [p], requirementId: 'hotel-payment' }) });
    expect(manual.status).toBe(200); release();
    const response = await pending; expect(response.status).toBe(200); const body = await response.json(); expect(body.assignments).toEqual([]);
    const saved = JSON.parse(await readFile(path.join(root, 'data/receipt-meta.json'), 'utf8')).metadata;
    expect(saved[p]).toMatchObject({ classifiedRequirementId: 'hotel-payment', classificationSource: 'manual' });
    expect(await readFile(path.join(root, p), 'utf8')).toBe('synthetic');
  } finally { release(); globalThis.fetch = originalFetch; await new Promise<void>((resolve) => server.close(() => resolve())); middleware.stopTimers(); await middleware.flushLogs(); await rm(root, { recursive: true, force: true }); }
});
