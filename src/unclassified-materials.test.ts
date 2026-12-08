import { describe, expect, it } from 'vitest';
import { unclassifiedMaterialPaths } from './unclassified-materials';

describe('刷新时仅识别新增材料', () => {
  it('结合服务器元数据，不把已有分类的扫描文件重新送入 AI', () => {
    const folder = 'materials/set';
    const files = [
      { path: `${folder}/hotel.png` }, { path: `${folder}/flight.png` },
      { path: `${folder}/new.png` }, { path: 'materials/other/new.png' },
    ];
    const metadata = { [`${folder}/hotel.png`]: { classifiedRequirementId: 'hotel-payment' },
      [`${folder}/flight.png`]: { classifiedWorkflowNodeId: 'transport-payment' } };
    expect(unclassifiedMaterialPaths(files, metadata, folder)).toEqual([`${folder}/new.png`]);
  });
  it('忽略用户移除的材料', () => {
    expect(unclassifiedMaterialPaths([{ path: 'x/deleted.png' }], {}, 'x', { 'x/deleted.png': true })).toEqual([]);
  });
});
