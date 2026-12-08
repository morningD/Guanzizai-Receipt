/** 从已打印的 CSF 单读取实际入账明细；无法明确核对时拒绝猜测。 */
export type CsfPrintedLine = { name: string; amountCny: number; remark: string };
export type CsfPrintedBill = { billNo: string; totalCny: number; lines: CsfPrintedLine[] };

export function parseCsfPrintedBill(text: string, expectedBillNo: string): CsfPrintedBill {
  if (!/^CSF\d+$/i.test(expectedBillNo)) throw new Error('软件服务费报账单号无效');
  const clean = text.replace(/\r/g, '');
  const billNo = clean.match(/报账单编号\s*(CSF\d+)/i)?.[1]?.toUpperCase();
  if (billNo !== expectedBillNo.toUpperCase()) throw new Error('报账单 PDF 单号与所选单号不一致');
  const totalMatch = clean.match(/合\s*计\s*[:：]\s*([\d,]+\.\d{2})/);
  const totalCny = Number(totalMatch?.[1]?.replace(/,/g, ''));
  if (!totalMatch || !Number.isFinite(totalCny)) throw new Error('无法从报账单 PDF 读取合计，请先核对原单');
  const lines: CsfPrintedLine[] = [];
  const body = clean.split(/序号\s+名称\s+价格\s+备注/)[1]?.split(/合\s*计\s*[:：]/)[0];
  if (!body) throw new Error('报账单 PDF 明细无法识别，请先核对原单');
  for (const row of body.split('\n')) {
    const match = row.match(/^\s*(?:\d+\s+)?(软件服务费)\s+([\d,]+\.\d{2})\s*(.*)$/);
    if (match) lines.push({ name: match[1], amountCny: Number(match[2].replace(/,/g, '')), remark: match[3].trim() });
    else if (row.trim() && lines.length) lines[lines.length - 1].remark += row.trim();
    else if (row.trim()) throw new Error('报账单 PDF 明细格式无法识别，请先核对原单');
  }
  if (!lines.length || Math.round(lines.reduce((sum, line) => sum + line.amountCny, 0) * 100) !== Math.round(totalCny * 100)) throw new Error('报账单明细与合计不一致，请先核对原单');
  return { billNo, totalCny, lines };
}

export type CsfDetailSnapshot = { expenseId?: string; merchant?: string; occurredAt?: string; paidCurrency?: string; paidAmount?: number; rateDate?: string; rateValue?: string; dj?: string; bz?: string };
/** 核对生成说明所用快照确实对应打印出的单据。 */
export function validateCsfDetailSnapshot(bill: CsfPrintedBill, snapshot: CsfDetailSnapshot[]): void {
  const compact = (value: string) => value.replace(/\s+/g, '');
  if (snapshot.length !== bill.lines.length || snapshot.some((item, i) => !Number.isFinite(Number(item.dj)) || Math.round(Number(item.dj) * 100) !== Math.round(bill.lines[i].amountCny * 100) || (item.bz && compact(item.bz) !== compact(bill.lines[i].remark)))) throw new Error('保存的填报明细与 elab 原单不一致，请先核对原单');
}
export function csfSnapshotResearchLine(item: CsfPrintedLine, saved: CsfDetailSnapshot) {
  if (!saved.paidCurrency || !Number.isFinite(saved.paidAmount) || (saved.paidCurrency !== 'CNY' && (!saved.rateDate || !saved.rateValue))) throw new Error('填报快照缺少原币金额或汇率信息，请核对报账单');
  return { ...item, service: saved.merchant || item.name, period: saved.occurredAt || '见原单', original: `${saved.paidCurrency} ${saved.paidAmount}`, rate: saved.paidCurrency === 'CNY' ? '不适用' : `${saved.rateDate} · 1 ${saved.paidCurrency} = CNY ${saved.rateValue}`, amount: item.amountCny.toFixed(2) };
}

/** 仅列用户确认的国外 AI 服务；明细下标绑定所选报账单。 */
export function selectResearchNoteLines(bill: CsfPrintedBill, indexes: unknown): Array<{ index: number; line: CsfPrintedLine }> {
  if (!Array.isArray(indexes) || !indexes.length || indexes.some((n) => !Number.isInteger(n) || n < 0 || n >= bill.lines.length) || new Set(indexes).size !== indexes.length) throw new Error('请选择报账单中的国外 AI 服务明细');
  return (indexes as number[]).slice().sort((a, b) => a - b).map((index) => ({ index, line: bill.lines[index] }));
}
