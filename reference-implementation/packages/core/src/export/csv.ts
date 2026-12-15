const FORMULA_START = /^[\t\r ]*[=+\-@]/;

/**
 * CSV cell with formula-injection neutralization (CWE-1236) + RFC 4180 quoting.
 * Numbers are written as-is (a negative number is not a formula); strings that could start a formula get a leading apostrophe.
 */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  const raw = v instanceof Date ? v.toISOString() : String(v);
  const s = FORMULA_START.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(s) || raw !== raw.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: readonly Record<string, unknown>[], columns: readonly { key: string; header: string }[], opts: { bom?: boolean; eol?: '\r\n' | '\n' } = {}): string {
  const eol = opts.eol ?? '\r\n';
  const lines = [columns.map((c) => csvCell(c.header)).join(','), ...rows.map((r) => columns.map((c) => csvCell(r[c.key])).join(','))];
  // UTF-8 BOM makes Excel open Arabic text correctly.
  return (opts.bom === false ? '' : '\uFEFF') + lines.join(eol) + eol;
}
