import { normalizeFlightSegments } from "../src/flight-segments";
import { parseRailwayInvoice } from "../src/classification-rules";

/** 从铁路客票原文读取乘车信息；不能以开票日期或文件名替代。 */
export function railwayTravelSegment(text: string, homeCity: string, context = "") {
  const ticket = parseRailwayInvoice(text);
  if (!ticket) return null;
  const home = homeCity.trim().replace(/市$/, "");
  const stationCity = (station: string) => {
    const name = station.replace(/站$/, "");
    if (home && (name === home || name === `${home}虹桥` || name === `${home}南` || name === `${home}北` || name === `${home}东` || name === `${home}西`)) return home;
    if (context.includes(name)) return name;
    const directional = name.match(/^(.{2,})[东西南北]$/)?.[1];
    if (directional && context.includes(directional)) return directional;
    if (/[东西南北]$/.test(name)) return "";
    return name;
  };
  const from = stationCity(ticket.from), to = stationCity(ticket.to);
  return from && to && from !== to ? { from, to, travelDate: ticket.date || undefined } : null;
}

/** 按最早出行日的航段推断目的地；日期缺失或同日目的地冲突时不猜测。 */
export function travelDestination(materials: unknown[], homeCity = ""): string {
  const routes = materials.flatMap((value) => normalizeFlightSegments(value) ?? []);
  const home = homeCity.trim().replace(/市$/, "").toUpperCase();
  if (home) {
    const candidates = new Set(routes.flatMap(({ from, to }) => {
      if (!from || !to) return [];
      if (from === home && to !== home) return [to];
      if (to === home && from !== home) return [from];
      return [];
    }));
    return candidates.size === 1 ? [...candidates][0] : "";
  }
  const segments = routes
    .filter((segment) => segment.from && segment.to && segment.travelDate)
    .sort((a, b) => a.travelDate!.localeCompare(b.travelDate!));
  if (!segments.length) return "";
  const firstDate = segments[0].travelDate;
  const destinations = new Set(segments.filter((segment) => segment.travelDate === firstDate).map((segment) => segment.to!));
  return destinations.size === 1 ? [...destinations][0] : "";
}

/** 仅由完整往返航段确定行程；开票、付款和文件日期都不能代表出行日。 */
export function travelPeriod(materials: unknown[], homeCity: string, destination: string): { start: string; end: string; days: number } | null {
  const home = homeCity.trim().replace(/市$/, "").toUpperCase();
  if (!home || !destination || home === destination) return null;
  const routes = materials.flatMap((value) => normalizeFlightSegments(value) ?? []);
  const dates = (from: string, to: string) => [...new Set(routes
    .filter((segment) => segment.from === from && segment.to === to && segment.travelDate)
    .map((segment) => segment.travelDate!))];
  const outbound = dates(home, destination);
  const inbound = dates(destination, home);
  if (outbound.length !== 1 || inbound.length !== 1) return null;
  const days = (Date.parse(`${inbound[0]}T00:00:00Z`) - Date.parse(`${outbound[0]}T00:00:00Z`)) / 86_400_000 + 1;
  return Number.isInteger(days) && days > 0 ? { start: outbound[0], end: inbound[0], days } : null;
}

export function travelSubmitSummary(name: string, destination: string, group?: string): string {
  if (!destination) return "";
  const summary = `${name.trim()}${destination}差旅`;
  return group ? `${summary} · ${group}` : summary;
}

export function travelSubmitDescription(destination: string, period: string, notice?: { organizer: string; activity: string }): string {
  const trip = destination ? `赴${destination}出差` : "出差";
  if (notice) {
    const conference = `${notice.organizer}${notice.activity ? `「${notice.activity}」` : ""}`;
    return `本人参加${conference || "相关"}会议${trip}${period}。`;
  }
  return `本人${trip}${period}。`;
}
