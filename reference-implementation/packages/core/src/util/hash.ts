import { createHash, timingSafeEqual } from 'node:crypto';

export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

function sortValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortValue);
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return Object.fromEntries(Object.keys(o).sort().map((k) => [k, sortValue(o[k])]));
  }
  return v;
}

/** Deterministic JSON (sorted keys). Used for payload fingerprints / idempotency keys. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

/** Constant-time equality for strings of ANY length (compares SHA-256 digests). */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

/** Approvals bind to THIS hash: any edit to the keyword rule or its definition produces a different version. */
export const ruleVersionHash = (keywordRule: unknown, definition: unknown): string => sha256Hex(stableStringify({ keywordRule, definition }));
