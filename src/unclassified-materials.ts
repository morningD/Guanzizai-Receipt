import type { ReceiptMeta } from './types';

/** 材料扫描只含文件属性；分类状态必须从服务端元数据读取。 */
export function unclassifiedMaterialPaths(
  files: ReadonlyArray<{ path: string }>, metadata: Record<string, ReceiptMeta>, folder: string,
  removedPaths: Record<string, boolean> = {},
) {
  return files.filter(({ path }) => path.startsWith(`${folder}/`) && !removedPaths[path]
    && !metadata[path]?.classifiedWorkflowNodeId && !metadata[path]?.classifiedRequirementId)
    .map(({ path }) => path).slice(0, 20);
}
