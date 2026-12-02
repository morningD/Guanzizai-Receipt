import { displayLog } from "./log-display";

export type TraceNode = { id: string; parentId: string; missingParent: boolean; entries: string[]; children: TraceNode[] };

/** 重建仅由已保存事件证明的父子关系，不为缺失步骤制造结果。 */
export function buildTraceTree(lines: string[]): TraceNode[] {
  const nodes = new Map<string, TraceNode>();
  const order: TraceNode[] = [];
  for (const [index, line] of lines.entries()) {
    const item = displayLog(line);
    const id = /^[a-f0-9]{16}$/.test(item.spanId) ? item.spanId : `unknown-${index}`;
    let node = nodes.get(id);
    if (!node) { node = { id, parentId: item.parentSpanId, missingParent: false, entries: [], children: [] }; nodes.set(id, node); order.push(node); }
    if (!node.parentId && item.parentSpanId) node.parentId = item.parentSpanId;
    node.entries.push(line);
  }
  const roots: TraceNode[] = [];
  for (const node of order) {
    const parent = nodes.get(node.parentId);
    let ancestor = parent;
    const seen = new Set([node.id]);
    while (ancestor && !seen.has(ancestor.id)) { seen.add(ancestor.id); ancestor = nodes.get(ancestor.parentId); }
    if (ancestor || !parent) { node.missingParent = Boolean(node.parentId); roots.push(node); }
    else parent.children.push(node);
  }
  return roots;
}
