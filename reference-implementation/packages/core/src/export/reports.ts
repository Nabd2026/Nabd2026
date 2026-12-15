import { toCsv } from './csv.ts';

export type CardExportRow = { createdAt: Date; priority: string; status: string; intent: string | null; contact: string; text: string | null; handledAt: Date | null };
export type MessageExportRow = { at: Date; direction: string; origin: string; type: string; contact: string; text: string | null; delivery: string | null; historical: boolean };

/** Arabic headers + UTF-8 BOM (Excel) + formula-injection neutralization (csvCell). `contact`/`text` are already masked/redacted by the caller unless the exporter has pii:read. */
export const cardsCsv = (rows: readonly CardExportRow[]): string =>
  toCsv(rows.map((r) => ({ ...r })), [
    { key: 'createdAt', header: 'التاريخ' }, { key: 'priority', header: 'الأولوية' }, { key: 'status', header: 'الحالة' }, { key: 'intent', header: 'النية' },
    { key: 'contact', header: 'جهة الاتصال' }, { key: 'text', header: 'النص' }, { key: 'handledAt', header: 'وقت المعالجة' },
  ]);

export const messagesCsv = (rows: readonly MessageExportRow[]): string =>
  toCsv(rows.map((r) => ({ ...r, historical: r.historical ? 'نعم' : 'لا' })), [
    { key: 'at', header: 'الوقت' }, { key: 'direction', header: 'الاتجاه' }, { key: 'origin', header: 'المصدر' }, { key: 'type', header: 'النوع' },
    { key: 'contact', header: 'جهة الاتصال' }, { key: 'text', header: 'النص' }, { key: 'delivery', header: 'حالة التسليم' }, { key: 'historical', header: 'سجل تاريخي' },
  ]);
