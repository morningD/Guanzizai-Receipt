import { expect, it } from 'vitest';
import { benchmarkRecognition } from './performance-benchmark';

it('串行和并发交替执行，分别统计失败和有标注的正确率', async () => {
  const calls: number[] = [];
  let tick = 0;
  const values = await benchmarkRecognition([0, 1, 2], 2, async (sample, _, trial) => {
    calls.push(trial);
    if (sample === 1) throw new Error('失败');
    return sample === 0 ? true : undefined;
  }, () => tick += 10);
  expect(values.map((value) => value.concurrency)).toEqual([1, 3, 3, 1]);
  expect(values).toEqual(Array.from({ length: 4 }, (_, i) => ({ concurrency: [1, 3, 3, 1][i], durationMs: 10, successful: 2, failed: 1, accurate: 1, evaluated: 1 })));
  expect(calls).toHaveLength(12);
});
