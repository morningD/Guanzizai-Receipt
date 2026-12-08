import { mapSettledWithLimit } from './bounded-concurrency';

export type PerfMeasurement = { concurrency: number; durationMs: number; successful: number; failed: number; accurate: number; evaluated: number };

/** 交替顺序抵消时间趋势；run 必须使用隔离测试副本。 */
export async function benchmarkRecognition<T>(samples: readonly T[], rounds: number, run: (sample: T, index: number, trial: number) => Promise<boolean | undefined>, now = () => performance.now()): Promise<PerfMeasurement[]> {
  if (!samples.length || !Number.isInteger(rounds) || rounds < 1 || rounds > 20) throw new RangeError('基准需要非空样本和 1–20 轮');
  const results: PerfMeasurement[] = [];
  for (let round = 0; round < rounds; round++) {
    const order = round % 2 ? [3, 1] : [1, 3];
    for (const concurrency of order) {
      const start = now();
      const settled = await mapSettledWithLimit(samples, concurrency, (sample, index) => run(sample, index, round * 2 + order.indexOf(concurrency)));
      const durationMs = Math.max(0, now() - start);
      const fulfilled = settled.filter((item): item is PromiseFulfilledResult<boolean | undefined> => item.status === 'fulfilled');
      results.push({ concurrency, durationMs, successful: fulfilled.length, failed: settled.length - fulfilled.length,
        evaluated: fulfilled.filter((item) => item.value !== undefined).length,
        accurate: fulfilled.filter((item) => item.value === true).length });
    }
  }
  return results;
}
