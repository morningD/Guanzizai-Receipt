/** 通过精确的 CSF 单号关联报账单与说明，避免相邻单号混配。 */
type CsfMaterial = { name: string; path: string; relatedCsfBillNo?: string };
export function csfReportFor<T extends CsfMaterial>(records: T[], billNo: string): T | undefined {
  const exact = billNo.toUpperCase();
  const candidates = records.filter((record) => /\.pdf$/i.test(record.name) && (record.name.match(/CSF\d+/ig) ?? []).some((number) => number.toUpperCase() === exact));
  return candidates.length === 1 ? candidates[0] : undefined;
}
export function csfResearchNoteFor<T extends CsfMaterial>(records: T[], billNo: string): T | undefined {
  const exact = billNo.toUpperCase();
  const candidates = records.filter((record) => {
    if (!/\.docx$/i.test(record.name)) return false;
    if (record.relatedCsfBillNo) return record.relatedCsfBillNo.toUpperCase() === exact;
    return record.name.toUpperCase().startsWith(`${exact}_`) && record.name.includes('科研工作相关性及必要性情况说明');
  });
  return candidates.length === 1 ? candidates[0] : undefined;
}
