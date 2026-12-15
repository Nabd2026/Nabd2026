export type Rec = Record<string, unknown>;

export const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
export const asRec = (v: unknown): Rec | null => (isRec(v) ? v : null);
export const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Non-empty string (numbers are stringified: Meta sometimes sends numeric ids). */
export const asStr = (v: unknown): string | null => {
  if (typeof v === 'string' && v.length > 0) return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
};

export const asNum = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
};

export const asBool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);

/** Meta timestamps are UNIX seconds (as strings). Tolerates milliseconds and rejects absurd values. */
export function parseMetaTimestamp(v: unknown): Date | null {
  const n = asNum(v);
  if (n === null) return null;
  const ms = n > 1e12 ? n : n * 1000;
  if (ms < 1.2e12 || ms > 4.1e12) return null; // ~2008 .. ~2099
  return new Date(ms);
}
