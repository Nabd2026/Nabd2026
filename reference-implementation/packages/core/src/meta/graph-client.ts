import { asArr, asBool, asNum, asRec, asStr } from '../util/guards.ts';
import { classifyMetaError, type MetaErrorInfo } from './errors.ts';
import { parseTemplateList, type TemplateInfo } from './templates.ts';

export class MetaApiError extends Error {
  readonly httpStatus: number | null;
  readonly code: number | null;
  readonly subcode: number | null;
  readonly fbtraceId: string | null;
  readonly info: MetaErrorInfo;
  constructor(message: string, o: { httpStatus: number | null; code: number | null; subcode: number | null; fbtraceId: string | null; info: MetaErrorInfo }) {
    super(message);
    this.name = 'MetaApiError';
    this.httpStatus = o.httpStatus; this.code = o.code; this.subcode = o.subcode; this.fbtraceId = o.fbtraceId; this.info = o.info;
  }
}

export type GraphConfig = { version: string; appId: string; appSecret: string; baseUrl?: string; fetchImpl?: typeof fetch; timeoutMs?: number };
const VERSION_RE = /^v\d{2}\.\d$/;
const TOKEN_LIKE = /EA[A-Za-z0-9]{20,}/g;

/**
 * Minimal Graph API client for the calls NABD needs. Tokens travel in the Authorization header (never in URLs we log).
 * The ONLY call with a secret in the query string is the code exchange, exactly as Meta documents it: never log its URL.
 * Endpoint paths/params below follow Meta's public docs at the time of writing: re-verify on each Graph version bump.
 */
export class GraphClient {
  readonly #cfg: Required<Omit<GraphConfig, 'fetchImpl'>> & { fetchImpl: typeof fetch };
  constructor(cfg: GraphConfig) {
    if (!VERSION_RE.test(cfg.version)) throw new Error('GraphClient: version must look like v26.0');
    if (!cfg.appId || !cfg.appSecret) throw new Error('GraphClient: appId and appSecret are required');
    this.#cfg = { baseUrl: 'https://graph.facebook.com', timeoutMs: 15_000, fetchImpl: fetch, ...cfg };
  }

  async #call(method: 'GET' | 'POST', path: string, o: { bearer?: string; query?: Record<string, string>; body?: Record<string, unknown> } = {}): Promise<Record<string, unknown>> {
    const url = new URL(`${this.#cfg.baseUrl}/${this.#cfg.version}/${path.replace(/^\/+/, '')}`);
    for (const [k, v] of Object.entries(o.query ?? {})) url.searchParams.set(k, v);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.#cfg.timeoutMs);
    try {
      let res: Response;
      try {
        res = await this.#cfg.fetchImpl(url, {
          method, signal: ctl.signal,
          headers: { ...(o.bearer ? { authorization: `Bearer ${o.bearer}` } : {}), ...(o.body ? { 'content-type': 'application/json' } : {}) },
          ...(o.body ? { body: JSON.stringify(o.body) } : {}),
        });
      } catch {
        throw new MetaApiError('Meta network error', { httpStatus: null, code: null, subcode: null, fbtraceId: null, info: classifyMetaError({ networkError: true }) });
      }
      let json: Record<string, unknown> = {};
      try { json = asRec(await res.json()) ?? {}; } catch { /* non-JSON body */ }
      if (!res.ok) {
        const e = asRec(json['error']) ?? {};
        const code = asNum(e['code']);
        throw new MetaApiError(`Meta API error ${code ?? res.status}: ${(asStr(e['message']) ?? 'unknown').replace(TOKEN_LIKE, '[token]').slice(0, 200)}`, {
          httpStatus: res.status, code, subcode: asNum(e['error_subcode']), fbtraceId: asStr(e['fbtrace_id']), info: classifyMetaError({ httpStatus: res.status, code }),
        });
      }
      return json;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Embedded Signup returns a short-lived authorization code that the BACKEND exchanges for the business token. */
  async exchangeCode(code: string): Promise<{ accessToken: string; expiresInSec: number | null }> {
    const j = await this.#call('GET', 'oauth/access_token', { query: { client_id: this.#cfg.appId, client_secret: this.#cfg.appSecret, code } });
    const token = asStr(j['access_token']);
    if (!token) throw new MetaApiError('Meta returned no access token', { httpStatus: 200, code: null, subcode: null, fbtraceId: null, info: { category: 'PERMANENT', retryable: false } });
    return { accessToken: token, expiresInSec: asNum(j['expires_in']) };
  }

  async subscribeApp(wabaId: string, token: string, override?: { callbackUri: string; verifyToken: string }): Promise<void> {
    const j = await this.#call('POST', `${wabaId}/subscribed_apps`, { bearer: token, body: override ? { override_callback_uri: override.callbackUri, verify_token: override.verifyToken } : {} });
    if (asBool(j['success']) !== true) throw new MetaApiError('subscribed_apps did not succeed', { httpStatus: 200, code: null, subcode: null, fbtraceId: null, info: { category: 'PERMANENT', retryable: false } });
  }

  async getPhoneNumber(phoneNumberId: string, token: string): Promise<{ displayPhoneNumber: string | null; verifiedName: string | null; qualityRating: string | null; platformType: string | null }> {
    const j = await this.#call('GET', phoneNumberId, { bearer: token, query: { fields: 'display_phone_number,verified_name,quality_rating,platform_type' } });
    return { displayPhoneNumber: asStr(j['display_phone_number']), verifiedName: asStr(j['verified_name']), qualityRating: asStr(j['quality_rating']), platformType: asStr(j['platform_type']) };
  }

  /** Coexistence: contacts + up-to-180-day history are requested ONCE, within 24h of onboarding. */
  async requestCoexistenceSync(phoneNumberId: string, token: string, syncType: 'smb_app_state_sync' | 'history'): Promise<void> {
    await this.#call('POST', `${phoneNumberId}/smb_app_data`, { bearer: token, body: { messaging_product: 'whatsapp', sync_type: syncType } });
  }

  /** All message templates of a WABA (paginated, ≤ 20 pages). Approval status here is the ONLY source of truth for template sends. */
  async listTemplates(wabaId: string, token: string): Promise<TemplateInfo[]> {
    const all: TemplateInfo[] = [];
    let after: string | null = null;
    for (let page = 0; page < 20; page++) {
      const j = await this.#call('GET', `${wabaId}/message_templates`, { bearer: token, query: { fields: 'name,language,status,category,components', limit: '100', ...(after ? { after } : {}) } });
      const p = parseTemplateList(j);
      all.push(...p.templates);
      if (!p.after) break;
      after = p.after;
    }
    return all;
  }

  /** `POST /{phone_number_id}/messages` → provider message id. The payload comes from buildCloudApiPayload (validated upstream). */
  async sendMessage(phoneNumberId: string, token: string, payload: Record<string, unknown>): Promise<{ messageId: string }> {
    const j = await this.#call('POST', `${phoneNumberId}/messages`, { bearer: token, body: payload });
    const id = asStr(asRec(asArr(j['messages'])[0])?.['id']);
    if (!id) throw new MetaApiError('Meta returned no message id', { httpStatus: 200, code: null, subcode: null, fbtraceId: null, info: { category: 'PERMANENT', retryable: false } });
    return { messageId: id };
  }

  async debugToken(inputToken: string): Promise<{ isValid: boolean; scopes: string[]; expiresAt: Date | null }> {
    const j = await this.#call('GET', 'debug_token', { bearer: `${this.#cfg.appId}|${this.#cfg.appSecret}`, query: { input_token: inputToken } });
    const d = asRec(j['data']) ?? {};
    const exp = asNum(d['expires_at']);
    return { isValid: asBool(d['is_valid']) === true, scopes: asArr(d['scopes']).map((s) => asStr(s)).filter((s): s is string => s !== null), expiresAt: exp && exp > 0 ? new Date(exp * 1000) : null };
  }
}
