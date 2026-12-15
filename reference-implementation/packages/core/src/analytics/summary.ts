import { PRIORITIES, type Priority } from '../engine/rules.ts';

export type CardRow = { priority: Priority; status: 'NEW' | 'SEEN' | 'HANDLED' | 'DISMISSED'; intent: string | null; createdAt: Date; handledAt: Date | null };
export type MessageRow = { direction: 'INBOUND' | 'OUTBOUND'; origin: 'CUSTOMER' | 'BUSINESS_APP_ECHO' | 'API' | 'HISTORY_SYNC'; at: Date; isHistorical: boolean };

export type DashboardSummary = {
  window: { from: string; to: string };
  messages: { inbound: number; outboundApp: number; outboundApi: number; historical: number };
  cards: { total: number; open: number; byPriority: Record<Priority, number>; byStatus: Record<string, number> };
  topIntents: { intent: string; count: number }[];
  hourly: number[]; // 24 buckets in the tenant's local time; customer inbound messages only (history excluded)
  responseMinutes: { handled: number; p50: number | null; p90: number | null };
};

/** Linear-interpolated percentile (the same definition most BI tools use). */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const rank = (p / 100) * (s.length - 1);
  const lo = Math.floor(rank), hi = Math.ceil(rank);
  return s[lo]! + (s[hi]! - s[lo]!) * (rank - lo);
}

const round1 = (n: number | null): number | null => (n === null ? null : Math.round(n * 10) / 10);

/** Pure spec of every dashboard number. History-sync records are counted separately and never inflate live metrics. */
export function summarize(i: { messages: readonly MessageRow[]; cards: readonly CardRow[]; from: Date; to: Date; timeZone: string; topN?: number }): DashboardSummary {
  const inWin = (d: Date) => d.getTime() >= i.from.getTime() && d.getTime() < i.to.getTime();
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: i.timeZone, hour: 'numeric', hourCycle: 'h23' }); // one formatter: cheap on large windows
  const hourOf = (d: Date) => Number(fmt.formatToParts(d).find((p) => p.type === 'hour')?.value ?? '0');
  const hourly = Array<number>(24).fill(0);
  const messages = { inbound: 0, outboundApp: 0, outboundApi: 0, historical: 0 };
  for (const m of i.messages) {
    if (!inWin(m.at)) continue;
    if (m.isHistorical || m.origin === 'HISTORY_SYNC') { messages.historical++; continue; }
    if (m.direction === 'INBOUND') { messages.inbound++; const h = hourOf(m.at); hourly[h] = (hourly[h] ?? 0) + 1; }
    else if (m.origin === 'BUSINESS_APP_ECHO') messages.outboundApp++;
    else messages.outboundApi++;
  }
  const byPriority = Object.fromEntries(PRIORITIES.map((p) => [p, 0])) as Record<Priority, number>;
  const byStatus: Record<string, number> = { NEW: 0, SEEN: 0, HANDLED: 0, DISMISSED: 0 };
  const intents = new Map<string, number>();
  const minutes: number[] = [];
  let total = 0;
  for (const c of i.cards) {
    if (!inWin(c.createdAt)) continue;
    total++; byPriority[c.priority]++; byStatus[c.status] = (byStatus[c.status] ?? 0) + 1;
    const k = c.intent ?? 'UNCLASSIFIED';
    intents.set(k, (intents.get(k) ?? 0) + 1);
    if (c.status === 'HANDLED' && c.handledAt) minutes.push(Math.max(0, (c.handledAt.getTime() - c.createdAt.getTime()) / 60_000));
  }
  const topIntents = [...intents].map(([intent, count]) => ({ intent, count })).sort((a, b) => b.count - a.count || a.intent.localeCompare(b.intent)).slice(0, i.topN ?? 8);
  return {
    window: { from: i.from.toISOString(), to: i.to.toISOString() }, messages,
    cards: { total, open: (byStatus['NEW'] ?? 0) + (byStatus['SEEN'] ?? 0), byPriority, byStatus }, topIntents, hourly,
    responseMinutes: { handled: minutes.length, p50: round1(percentile(minutes, 50)), p90: round1(percentile(minutes, 90)) },
  };
}
