import { describe, expect, it } from 'vitest';
import { mapSettledWithLimit } from './bounded-concurrency';

describe('独立材料并发调度', () => {
  it('限制同时运行的任务数，结果按原输入顺序返回，单份失败不影响其他材料', async () => {
    let running = 0, peak = 0;
    const result = await mapSettledWithLimit([0, 1, 2, 3, 4, 5], 3, async (item) => {
      running++; peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, item % 2 ? 2 : 5));
      running--;
      if (item === 2) throw new Error('临时失败');
      return item * 10;
    });
    expect(peak).toBe(3);
    expect(result.map((item) => item.status)).toEqual(['fulfilled', 'fulfilled', 'rejected', 'fulfilled', 'fulfilled', 'fulfilled']);
    expect(result[5]).toEqual({ status: 'fulfilled', value: 50 });
  });
});
