import type { ExpenseLine } from './types';

type LineKind = ExpenseLine['kind'];
export function newLineTitleTemplates(now: Date): Record<LineKind, { title: string; cursor: number; hint: string; placeholder: string }> {
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const internationalPrefix = `${year}国际`;
  const domesticPrefix = `${year}国内`;
  const travelPrefix = `${year}年${month}月`;
  const dailyPrefix = `${travelPrefix}日常`;
  const daily = `${dailyPrefix}票据`;
  return {
    国际会议: { title: `${internationalPrefix}会议`, cursor: internationalPrefix.length, placeholder: '会议名', hint: `在“国际”和“会议”之间填写会议名，例如 ${year}国际AAAI会议` },
    国内会议: { title: `${domesticPrefix}会议`, cursor: domesticPrefix.length, placeholder: '会议名', hint: `在“国内”和“会议”之间填写会议名，例如 ${year}国内CCF会议` },
    国内差旅: { title: `${travelPrefix}差旅`, cursor: travelPrefix.length, placeholder: '地名', hint: `在“月”和“差旅”之间填写地名，例如 ${travelPrefix}杭州差旅` },
    日常: { title: daily, cursor: dailyPrefix.length, placeholder: '类型', hint: `可填写费用类型，例如 ${dailyPrefix}打车票据` },
  };
}
