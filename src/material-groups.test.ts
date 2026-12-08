import { describe, expect, it } from 'vitest';
import { groupLinkedMaterials } from './material-groups';
import { emptyFormalModel } from './formal-model';

type Entry = { file: { path: string }; rank: number };
const e = (name: string, rank = 0): Entry => ({ file: { path: name }, rank });
const rank = (item: Entry) => item.rank;
const model = () => ({ ...emptyFormalModel(), expenses: [
  { id: 'out', setId: 'trip' }, { id: 'back', setId: 'trip' }, { id: 'hotel', setId: 'trip' }, { id: 'foreign', setId: 'other' },
] as ReturnType<typeof emptyFormalModel>['expenses'], evidence: [
  { id: 'io', path: 'out.pdf', typeId: 'invoice' }, { id: 'ib', path: 'back.pdf', typeId: 'invoice' },
  { id: 'pay', path: 'payment.png', typeId: 'payment-proof' }, { id: 'trip', path: 'trip.png', typeId: 'transport-ticket' },
  { id: 'hotel', path: 'hotel.pdf', typeId: 'invoice' }, { id: 'schedule', path: 'schedule.png', typeId: 'fee-schedule' },
] as ReturnType<typeof emptyFormalModel>['evidence'], links: [
  { evidenceId: 'io', expenseId: 'out', role: 'primary' }, { evidenceId: 'ib', expenseId: 'back', role: 'primary' },
  { evidenceId: 'pay', expenseId: 'out', role: 'payment' }, { evidenceId: 'pay', expenseId: 'back', role: 'payment' },
  { evidenceId: 'trip', expenseId: 'out', role: 'itinerary' }, { evidenceId: 'trip', expenseId: 'back', role: 'itinerary' },
  { evidenceId: 'hotel', expenseId: 'hotel', role: 'primary' },
] as ReturnType<typeof emptyFormalModel>['links'] });

describe('关联材料显示分组', () => {
  it('两笔发票共用付款和往返凭证时合为一组，发票在首位', () => {
    const entries = [e('trip.png', 1), e('out.pdf', 2), e('payment.png'), e('back.pdf', 2), e('hotel.pdf', 2)];
    const groups = groupLinkedMaterials(entries, model(), 'trip', new Map(), rank).map(g => g.map(x => x.file.path));
    expect(groups).toEqual([['out.pdf', 'trip.png', 'payment.png', 'back.pdf'], ['hotel.pdf']]);
  });
  it('共用费用清单不把不同费用合并成一组', () => {
    const x = model(); x.links = x.links.filter(l => !['pay','trip'].includes(l.evidenceId));
    x.links.push({ evidenceId: 'schedule', expenseId: 'out', role: 'standard' }, { evidenceId: 'schedule', expenseId: 'back', role: 'standard' });
    const groups = groupLinkedMaterials([e('out.pdf',2), e('back.pdf',2), e('schedule.png')], x, 'trip', new Map([['schedule.png', new Set(['out','back'])]]), rank);
    expect(groups.map(g => g.map(x => x.file.path))).toEqual([['out.pdf','schedule.png'], ['back.pdf']]);
  });
  it('跨票据集关联不影响当前组', () => {
    const x = model();x.links = x.links.filter(l => !(l.evidenceId === 'pay' && l.expenseId === 'back'));
    x.links.push({evidenceId:'pay',expenseId:'foreign',role:'payment'});
    const groups = groupLinkedMaterials([e('out.pdf',2),e('back.pdf',2),e('payment.png')],x,'trip',new Map(),rank);
    expect(groups.map(g=>g.map(x=>x.file.path))).toEqual([['out.pdf','payment.png'],['back.pdf']]);
  });
});
