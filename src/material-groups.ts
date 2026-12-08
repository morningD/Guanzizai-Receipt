import type { FormalModelState } from './formal-model';

/** 按本集费用与证据的实际关联分组；付款/行程可连接多笔费用，共用费用清单不合并不同消费。 */
export function groupLinkedMaterials<T extends { file: { path: string } }>(
  entries: T[], model: FormalModelState | null, setId: string,
  sharedSchedules: ReadonlyMap<string, ReadonlySet<string>>, rank: (entry: T) => number,
): T[][] {
  if (!model) return entries.map((entry) => [entry]);
  const expenseIds = new Set(model.expenses.filter((expense) => expense.setId === setId).map((expense) => expense.id));
  const evidence = new Map(model.evidence.map((item) => [item.id, item]));
  const parents = new Map([...expenseIds].map((id) => [id, id]));
  const root = (id: string): string => {
    let current = id;
    while (parents.get(current) && parents.get(current) !== current) current = parents.get(current)!;
    return current;
  };
  const pathExpenses = new Map<string, Set<string>>();
  const primaryPaths = new Set<string>();
  const mergeablePaths = new Set<string>();
  for (const link of model.links) {
    if (!expenseIds.has(link.expenseId)) continue;
    const item = evidence.get(link.evidenceId);
    if (!item) continue;
    const ids = pathExpenses.get(item.path) ?? new Set<string>();
    ids.add(link.expenseId); pathExpenses.set(item.path, ids);
    if (link.role === 'primary') primaryPaths.add(item.path);
    if (item.typeId !== 'fee-schedule') mergeablePaths.add(item.path);
  }
  const visiblePaths = new Set(entries.map((entry) => entry.file.path));
  for (const [path, ids] of pathExpenses) {
    if (!visiblePaths.has(path) || !mergeablePaths.has(path)) continue;
    const [first, ...others] = [...ids];
    for (const id of others) parents.set(root(id), root(first));
  }
  const headings = new Map<string, { entry: T; rank: number }>();
  for (const entry of entries) {
    if (!primaryPaths.has(entry.file.path)) continue;
    for (const id of pathExpenses.get(entry.file.path) ?? []) {
      const key = root(id), priority = rank(entry);
      if (priority > (headings.get(key)?.rank ?? 0)) headings.set(key, { entry, rank: priority });
    }
  }
  const groups: T[][] = [];
  const grouped = new Map<string, T[]>();
  for (const entry of entries) {
    const ids = pathExpenses.get(entry.file.path);
    const shared = sharedSchedules.get(entry.file.path);
    const candidates = shared?.size ? [...shared] : [...(ids ?? [])];
    const key = candidates.filter((id) => expenseIds.has(id)).map(root).find((id) => headings.has(id));
    const heading = key ? headings.get(key) : undefined;
    if (!key || !heading) { groups.push([entry]); continue; }
    let group = grouped.get(key);
    if (!group) { group = [heading.entry]; grouped.set(key, group); groups.push(group); }
    if (entry !== heading.entry) group.push(entry);
  }
  return groups;
}
