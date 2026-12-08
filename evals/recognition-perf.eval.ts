/** 手动性能基准：只在系统临时目录创建测试服务和材料副本，不写入用户票据集。 */
import { it, expect } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createLocalMaterialsMiddleware } from '../server/local-materials';
import { createWorkspaceRegistryStore } from '../server/workspace-registry';
import { createCredentialStore } from '../server/credential-store';
import { API_KEYCHAIN_SERVICE, workspaceCredentialService } from '../server/credential-services';
import { writeAiSettings } from '../server/settings';
import { benchmarkRecognition } from '../src/performance-benchmark';

it('固定真实样本：交替对比串行与并发 3', async () => {
  const manifestPath = process.env.RECEIPT_PERF_MANIFEST;
  const profileId = process.env.RECEIPT_PERF_PROFILE;
  if (!manifestPath || !profileId) throw new Error('请设置 RECEIPT_PERF_MANIFEST 和 RECEIPT_PERF_PROFILE，参见 docs/PERFORMANCE.md');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { requirements: Array<{id:string;label:string;hint:string}>; samples: Array<{path:string;amount?:number;currency?:string;node?:string;preferredRequirementId?:string}> };
  if (!Array.isArray(manifest.samples) || !manifest.samples.length || !Array.isArray(manifest.requirements) || !manifest.requirements.length) throw new Error('基准清单缺少 samples 或 requirements');
  const rounds = Number(process.env.RECEIPT_PERF_ROUNDS || '2');
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 20) throw new Error('RECEIPT_PERF_ROUNDS 必须为 1–20');
  const sourceRoot = process.env.RECEIPT_PERF_SOURCE_ROOT || process.cwd();
  const registry = await createWorkspaceRegistryStore(sourceRoot).read();
  const profile = registry?.profiles.find((item) => item.profileId === profileId);
  if (!profile) throw new Error('基准用户工作空间不存在');
  const sourceServer = process.env.RECEIPT_PERF_SETTINGS_SERVER || 'http://127.0.0.1:8030';
  const settingsResponse = await fetch(`${sourceServer}/workspace/${encodeURIComponent(profileId)}/api/ai-settings`);
  if (!settingsResponse.ok) throw new Error('无法读取当前用户 AI 配置');
  const settings = (await settingsResponse.json()).settings as { backend?: string; model?: string; apiBaseUrl?: string };
  if (settings.backend !== 'api') throw new Error('本基准目前支持 API 后端');
  const secret = createCredentialStore(sourceRoot, sourceRoot);
  const credentials = { read: () => secret.read(workspaceCredentialService(API_KEYCHAIN_SERVICE, profile.credentialNamespace)), save: async () => {}, has: async () => true, saveIfMissing: async () => false };
  const root = await mkdtemp(path.join(tmpdir(), 'receipt-perf-'));
  const middleware = createLocalMaterialsMiddleware({ experimentalWorkspaceRoot: root, experimentalWorkspaceProfileId: 'user-perf', experimentalCredentialNamespace: randomUUID().replaceAll('-', ''), experimentalCredentials: credentials });
  const server = createServer((req, res) => { void middleware(req, res, () => res.writeHead(404).end()); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await writeAiSettings(root, settings);
    const inputs = await Promise.all(manifest.samples.map(async (sample) => ({ ...sample, data: await readFile(sample.path), ext: path.extname(sample.path).toLowerCase() })));
    const base = `http://127.0.0.1:${(server.address() as {port:number}).port}`;
    const results = await benchmarkRecognition(inputs, rounds, async (sample, index, trial) => {
      const folder = `01_报销材料/10_办理中/perf-${trial}`;
      await mkdir(path.join(root, folder), { recursive: true });
      const file = `${folder}/${index}${sample.ext}`;
      await writeFile(path.join(root, file), sample.data);
      const response = await fetch(`${base}/api/auto-classify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder, paths: [file], requirements: manifest.requirements, backend: settings.backend, model: settings.model, preferredRequirementId: sample.preferredRequirementId }), signal: AbortSignal.timeout(180_000) });
      const body = await response.json() as { assignments?: Array<{amount?:string;currency?:string;requirementId:string}> };
      if (!response.ok || body.assignments?.length !== 1) throw new Error('单份识别失败');
      const result = body.assignments[0];
      const hasExpected = sample.amount !== undefined || Boolean(sample.currency || sample.node);
      return hasExpected ? (sample.amount === undefined || Number(result.amount) === sample.amount) && (!sample.currency || sample.currency === result.currency) && (!sample.node || sample.node === result.requirementId) : undefined;
    });
    for (const concurrency of [1, 3]) {
      const group = results.filter((result) => result.concurrency === concurrency);
      const sorted = group.map((result) => Math.round(result.durationMs)).sort((a,b)=>a-b);
      process.stdout.write(JSON.stringify({ concurrency, rounds: group.length, samplesPerRound: inputs.length, medianMs: sorted[Math.ceil(sorted.length / 2) - 1], p95Ms: sorted[Math.ceil(sorted.length * .95) - 1], successful: group.reduce((a,b)=>a+b.successful,0), failed: group.reduce((a,b)=>a+b.failed,0), accurate: group.reduce((a,b)=>a+b.accurate,0), evaluated: group.reduce((a,b)=>a+b.evaluated,0) }) + '\n');
    }
    expect(results.every((result) => result.failed === 0 && result.accurate === result.evaluated)).toBe(true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve())); middleware.stopTimers(); await middleware.flushLogs(); await rm(root, { recursive: true, force: true });
  }
}, 600_000);
