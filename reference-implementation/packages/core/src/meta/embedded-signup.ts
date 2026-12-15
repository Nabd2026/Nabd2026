import { asArr, asBool, asRec, asStr } from '../util/guards.ts';

/** Embedded Signup posts `window.postMessage` events from these origins only. Anything else must be ignored. */
export const ES_TRUSTED_ORIGINS: readonly string[] = [
  'https://www.facebook.com',
  'https://web.facebook.com',
  'https://business.facebook.com',
];
export function isTrustedMetaOrigin(origin: string): boolean {
  return ES_TRUSTED_ORIGINS.includes(origin);
}

export type SignupFinish = {
  kind: 'FINISH'; event: string; wabaId: string; phoneNumberId: string | null; businessId: string | null;
  onBizApp: boolean | null; coexistence: boolean;
};
export type ParsedSignup =
  | SignupFinish
  | { kind: 'CANCEL'; step: string | null }
  | { kind: 'ERROR'; errorId: string | null; message: string | null; sessionId: string | null }
  | { kind: 'AMBIGUOUS'; reason: 'MULTIPLE_MESSAGING_ACCOUNTS'; ids: string[] }
  | { kind: 'IGNORED' };

/**
 * Parses the Embedded Signup `message` event (v5 shape, tolerant of v4).
 * v5: `messaging_account_ids` replaces `waba_id` (read only when it holds exactly ONE id, otherwise ask the user).
 * Coexistence is detected from `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` or `is_on_biz_app === true`.
 */
export function parseEmbeddedSignupMessage(input: unknown): ParsedSignup {
  let obj: unknown = input;
  if (typeof input === 'string') {
    if (input.length > 20_000) return { kind: 'IGNORED' };
    try { obj = JSON.parse(input); } catch { return { kind: 'IGNORED' }; }
  }
  const root = asRec(obj);
  if (!root || root['type'] !== 'WA_EMBEDDED_SIGNUP') return { kind: 'IGNORED' };
  const event = asStr(root['event']) ?? '';
  const data = asRec(root['data']) ?? {};

  if (event.startsWith('FINISH')) {
    const ids = asArr(data['messaging_account_ids']).map((x) => asStr(x)).filter((x): x is string => x !== null);
    let waba = asStr(data['waba_id']);
    if (!waba) {
      if (ids.length > 1) return { kind: 'AMBIGUOUS', reason: 'MULTIPLE_MESSAGING_ACCOUNTS', ids };
      waba = ids[0] ?? null;
    }
    if (!waba) return { kind: 'ERROR', errorId: null, message: 'FINISH_WITHOUT_WABA', sessionId: asStr(data['session_id']) };
    const onBiz = asBool(data['is_on_biz_app']);
    return {
      kind: 'FINISH', event, wabaId: waba, phoneNumberId: asStr(data['phone_number_id']), businessId: asStr(data['business_id']),
      onBizApp: onBiz, coexistence: event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING' || onBiz === true,
    };
  }
  if (event.startsWith('CANCEL')) {
    const message = asStr(data['error_message']);
    const errorId = asStr(data['error_id']);
    if (message || errorId) return { kind: 'ERROR', errorId, message, sessionId: asStr(data['session_id']) };
    return { kind: 'CANCEL', step: asStr(data['current_step']) };
  }
  return { kind: 'IGNORED' };
}

export type QrGateDecision = { ok: true } | { ok: false; status: 'OFFICIAL_QR_NOT_AVAILABLE'; reason: string };

export const QR_NOT_AVAILABLE_MESSAGE_AR =
  'لم توفر Meta رمز QR رسميًا لهذا التدفق. لم يتم ربط الحساب لأن وضع الاتصال الحالي يشترط QR فقط.';

/**
 * QR-only gate. The Meta popup does not expose a "QR displayed" event, so the gate relies on the COMPLETION type:
 * only the Business-app (Coexistence) completion proves the QR path was used. A plain OTP completion is rejected.
 * (Implementation assumption: re-verify against live sessions on every Embedded Signup version bump.)
 */
export function qrGate(f: SignupFinish): QrGateDecision {
  if (f.coexistence) return { ok: true };
  return { ok: false, status: 'OFFICIAL_QR_NOT_AVAILABLE', reason: QR_NOT_AVAILABLE_MESSAGE_AR };
}
