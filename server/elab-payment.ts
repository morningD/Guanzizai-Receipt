/** 前置单按关联的支付凭证取实付；同一证据的重复关系不重复计入。 */
type Item = Record<string, unknown>;
type Rate = { currency: string; cnyRate: number; effectiveDate?: string; updatedAt?: string; source?: string };
export function elabPayment(expense: Item, evidence: Item[], links: Item[], rates: Rate[]) {
  const related = links.filter((link) => link.expenseId === expense.id && (link.role === 'payment' || link.role === 'paired-support'));
  const preferred = related.filter((link) => link.role === 'paired-support');
  const select = (items: Item[]) => [...new Set(items.map((item) => String(item.evidenceId)))].map((id) => evidence.find((item) => item.id === id)).filter((item): item is Item => !!item && item.typeId === 'payment-proof');
  const preferredPayments = select(preferred);
  const payments = preferredPayments.length ? preferredPayments : select(related);
  const values = new Map<string, {amount: number; currency: string}>();
  for (const payment of payments) {
    const extracted = payment.extracted as Item | undefined;
    const amount = Number(extracted?.amount);
    const currency = String(extracted?.currency ?? '').toUpperCase();
    if (Number.isFinite(amount) && amount > 0 && currency) values.set(`${currency}:${amount}`, { amount, currency });
  }
  if (values.size !== 1 || values.size && payments.some((payment) => (!Number.isFinite(Number((payment.extracted as Item | undefined)?.amount)) || Number((payment.extracted as Item | undefined)?.amount) <= 0) || !(payment.extracted as Item | undefined)?.currency)) throw new Error(`费用 ${String(expense.merchant ?? expense.id)} 的关联支付金额缺失或存在多个不同金额，请先核对支付记录`);
  const paid = [...values.values()][0];
  if (paid.currency === 'CNY') return { ...paid, amountCny: paid.amount, note: '', rateDate: '', rateValue: '' };
  const rate = rates.find((item) => item.currency === paid.currency && Number.isFinite(item.cnyRate) && item.cnyRate > 0 && /^\d{4}-\d{2}-\d{2}$/.test(item.effectiveDate ?? item.updatedAt ?? ''));
  if (!rate) throw new Error(`缺少 ${paid.currency} 的有效汇率及日期，请先更新汇率口径`);
  const date = rate.effectiveDate ?? rate.updatedAt;
  const displayedRate = rate.cnyRate.toFixed(3);
  const conversionRate = Number(displayedRate);
  if (conversionRate <= 0) throw new Error(`${paid.currency} 汇率保留三位小数后为零，请先核对汇率口径`);
  const amountCny = Math.round((paid.amount * conversionRate + Number.EPSILON) * 100) / 100;
  return { ...paid, amountCny, rateDate: date ?? "", rateValue: displayedRate, note: `${paid.currency} ${paid.amount}，按${date}汇率 1 ${paid.currency}=CNY ${displayedRate} 折合 CNY ${amountCny.toFixed(2)}` };
}

/** 面板确认后汇率或实付发生变化时，要求重新生成计划，避免旧金额配新备注。 */
export function assertElabPaymentBasis(current: string, confirmed: unknown): void {
  if ((current || confirmed) && current !== confirmed) throw new Error("外币实付或汇率口径已变化，请重新生成填报计划并确认");
}

/** 品名优先取该笔费用关联的原始收据/发票的规范文件名，不从支付平台名称推断。 */
export function elabServiceName(expense: Item, evidence: Item[], links: Item[]): string {
  const ids = new Set(links.filter((link) => link.expenseId === expense.id && link.role === 'primary').map((link) => String(link.evidenceId)));
  const names = new Set<string>();
  for (const item of evidence) {
    if (!ids.has(String(item.id)) || typeof item.path !== 'string') continue;
    const name = item.path.split('/').pop() ?? '';
    const parts = name.replace(/\.[^.]+$/, '').split('_');
    if (parts.length < 3 || !/^\d{4}-\d{2}-\d{2}$/.test(parts[0])) continue;
    // 新规范为 日期_商户_产品_材料类别；历史规范也可能是 日期_商户_产品 收据。
    const candidate = (parts.length >= 4 && !/^(?:[1-9]|1[0-2])月付款$/.test(parts[2]) ? parts[2] : parts[1]).trim();
    const product = candidate.replace(/\s*(?:AI\s*订阅)?(?:电子)?(?:收据|发票|账单|支付记录|支付凭证|费用清单|凭证|截图)$/i, '').trim();
    if (!product || /^(?:AI\s*订阅|云服务|软件服务费|收据|发票|账单|凭证|支付|费用清单|截图|报账单)$/i.test(product) || /^(?:CNY|USD|SGD|EUR|JPY|HKD)\d/i.test(product)) continue;
    names.add(product);
  }
  return names.size === 1 ? [...names][0] : String(expense.merchant ?? '').replace(/(股份)?有限公司$/, '');
}
