import { describe, expect, it } from 'vitest';
import { csfReportFor, csfResearchNoteFor } from './csf-material-pair';
describe('CSF 报账单与科研说明配对', () => {
  const records = [
    { path: 'a', name: '2026_CSF1234567_报账单.pdf' },
    { path: 'b', name: '2026_CSF12345678_报账单.pdf' },
    { path: 'c', name: 'CSF1234567_科研工作相关性及必要性情况说明_待核对.docx', relatedCsfBillNo: 'CSF1234567' },
    { path: 'd', name: 'CSF12345678_科研工作相关性及必要性情况说明.docx', relatedCsfBillNo: 'CSF12345678' },
  ];
  it('按精确单号找到对应文件，避免不同单号前缀混配', () => {
    expect(csfReportFor(records, 'CSF1234567')?.path).toBe('a');
    expect(csfResearchNoteFor(records, 'CSF1234567')?.path).toBe('c');
    expect(csfReportFor(records, 'CSF12345678')?.path).toBe('b');
    expect(csfResearchNoteFor(records, 'CSF12345678')?.path).toBe('d');
  });
  it('数据冲突或多个候选时不猜配', () => {
    expect(csfReportFor([...records, { ...records[0], path: 'duplicate' }], 'CSF1234567')).toBeUndefined();
    expect(csfResearchNoteFor([{ ...records[2], relatedCsfBillNo: 'CSF9999999' }], 'CSF1234567')).toBeUndefined();
    expect(csfResearchNoteFor([{ ...records[2], relatedCsfBillNo: undefined }], 'CSF1234567')?.path).toBe('c');
  });
});
