export type MetaErrorCategory = 'RATE_LIMIT' | 'TRANSIENT' | 'REAUTH' | 'WINDOW_CLOSED' | 'POLICY' | 'INVALID_REQUEST' | 'PERMANENT';
export type MetaErrorInfo = { category: MetaErrorCategory; retryable: boolean };

// Codes below follow Meta's public error-code reference; re-verify on every Graph API version bump.
const RATE = new Set([4, 17, 32, 613, 80007, 130429, 131056]);
const TRANSIENT = new Set([1, 2, 131000, 131016, 133004]);
const REAUTH = new Set([102, 190, 463, 467]);
const WINDOW = new Set([131047]);
const POLICY = new Set([10, 131026, 131030, 131031, 131048, 131049]);
const INVALID = new Set([100, 131008, 131009, 131021, 131051, 131052, 131053]);

export function classifyMetaError(e: { httpStatus?: number | undefined; code?: number | null | undefined; networkError?: boolean | undefined }): MetaErrorInfo {
  const code = e.code ?? null;
  if (code !== null) {
    if (RATE.has(code)) return { category: 'RATE_LIMIT', retryable: true };
    if (TRANSIENT.has(code)) return { category: 'TRANSIENT', retryable: true };
    if (REAUTH.has(code)) return { category: 'REAUTH', retryable: false };
    if (WINDOW.has(code)) return { category: 'WINDOW_CLOSED', retryable: false };
    if (POLICY.has(code) || (code >= 200 && code <= 299)) return { category: 'POLICY', retryable: false };
    if (INVALID.has(code) || (code >= 132000 && code <= 132999)) return { category: 'INVALID_REQUEST', retryable: false };
  }
  if (e.networkError) return { category: 'TRANSIENT', retryable: true };
  const s = e.httpStatus;
  if (s === undefined) return { category: 'TRANSIENT', retryable: true };
  if (s === 429) return { category: 'RATE_LIMIT', retryable: true };
  if (s >= 500) return { category: 'TRANSIENT', retryable: true };
  if (s === 401) return { category: 'REAUTH', retryable: false };
  if (s === 403) return { category: 'POLICY', retryable: false };
  if (s >= 400) return { category: 'INVALID_REQUEST', retryable: false };
  return { category: 'PERMANENT', retryable: false };
}
