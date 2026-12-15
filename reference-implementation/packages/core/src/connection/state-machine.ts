export const ACCOUNT_TYPES = ['WHATSAPP_BUSINESS_APP_COEXISTENCE', 'WHATSAPP_BUSINESS_PLATFORM', 'WHATSAPP_MESSENGER_PERSONAL', 'WHATSAPP_LINKED_DEVICE'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const CONNECTION_STATUSES = [
  'DRAFT', 'EMBEDDED_SIGNUP_STARTED', 'META_AUTHORIZED', 'COEXISTENCE_PENDING', 'QR_DISPLAYED_BY_META', 'QR_CONFIRMED',
  'PHONE_NUMBER_REGISTERED', 'WEBHOOK_SUBSCRIBED', 'VERIFYING', 'ACTIVE', 'DEGRADED', 'REAUTH_REQUIRED',
  'OFFBOARDED', 'RECONNECT_PENDING', 'DISCONNECTED', 'CANCELLED', 'EXPIRED',
  'NOT_ELIGIBLE', 'OFFICIAL_QR_NOT_AVAILABLE', 'UNSUPPORTED_OFFICIAL_INTEGRATION', 'FAILED',
  'LINKED_DEVICE_CONNECTING', 'LINKED_DEVICE_QR_PENDING', 'LINKED_DEVICE_CONNECTED',
] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

const FAIL_EXIT: readonly ConnectionStatus[] = ['FAILED', 'CANCELLED', 'EXPIRED'];

const TRANSITIONS: Record<ConnectionStatus, readonly ConnectionStatus[]> = {
  DRAFT: ['EMBEDDED_SIGNUP_STARTED', 'LINKED_DEVICE_CONNECTING', 'CANCELLED', 'EXPIRED'],
  EMBEDDED_SIGNUP_STARTED: ['META_AUTHORIZED', 'NOT_ELIGIBLE', 'OFFICIAL_QR_NOT_AVAILABLE', ...FAIL_EXIT],
  META_AUTHORIZED: ['COEXISTENCE_PENDING', 'QR_CONFIRMED', 'NOT_ELIGIBLE', 'OFFICIAL_QR_NOT_AVAILABLE', ...FAIL_EXIT],
  COEXISTENCE_PENDING: ['QR_DISPLAYED_BY_META', 'QR_CONFIRMED', 'NOT_ELIGIBLE', 'OFFICIAL_QR_NOT_AVAILABLE', ...FAIL_EXIT],
  QR_DISPLAYED_BY_META: ['QR_CONFIRMED', ...FAIL_EXIT],
  QR_CONFIRMED: ['PHONE_NUMBER_REGISTERED', 'WEBHOOK_SUBSCRIBED', 'FAILED'],
  PHONE_NUMBER_REGISTERED: ['WEBHOOK_SUBSCRIBED', 'FAILED'],
  WEBHOOK_SUBSCRIBED: ['VERIFYING', 'FAILED'],
  VERIFYING: ['ACTIVE', 'DEGRADED', 'FAILED'],
  ACTIVE: ['DEGRADED', 'REAUTH_REQUIRED', 'OFFBOARDED', 'DISCONNECTED', 'VERIFYING'],
  DEGRADED: ['ACTIVE', 'REAUTH_REQUIRED', 'OFFBOARDED', 'DISCONNECTED', 'FAILED'],
  REAUTH_REQUIRED: ['EMBEDDED_SIGNUP_STARTED', 'DISCONNECTED'],
  OFFBOARDED: ['RECONNECT_PENDING', 'DISCONNECTED'],
  RECONNECT_PENDING: ['VERIFYING', 'OFFBOARDED', 'FAILED'],
  FAILED: ['DISCONNECTED'],
  LINKED_DEVICE_CONNECTING: ['LINKED_DEVICE_QR_PENDING', 'LINKED_DEVICE_CONNECTED', 'DEGRADED', 'REAUTH_REQUIRED', 'FAILED', 'CANCELLED', 'DISCONNECTED'],
  LINKED_DEVICE_QR_PENDING: ['LINKED_DEVICE_CONNECTED', 'LINKED_DEVICE_CONNECTING', 'FAILED', 'CANCELLED', 'EXPIRED', 'DISCONNECTED'],
  LINKED_DEVICE_CONNECTED: ['LINKED_DEVICE_CONNECTING', 'DEGRADED', 'REAUTH_REQUIRED', 'DISCONNECTED'],
  CANCELLED: [], EXPIRED: [], NOT_ELIGIBLE: [], OFFICIAL_QR_NOT_AVAILABLE: [], DISCONNECTED: [],
  UNSUPPORTED_OFFICIAL_INTEGRATION: [], // terminal for legacy personal Messenger records
};

export function canTransition(from: ConnectionStatus, to: ConnectionStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export class InvalidTransitionError extends Error {
  readonly from: ConnectionStatus;
  readonly to: ConnectionStatus;
  constructor(from: ConnectionStatus, to: ConnectionStatus) {
    super(`Invalid connection transition ${from} -> ${to}`);
    this.name = 'InvalidTransitionError';
    this.from = from;
    this.to = to;
  }
}

export class ActivationBlockedError extends Error {
  readonly missing: string[];
  constructor(missing: string[]) {
    super(`Activation blocked: ${missing.join(', ')}`);
    this.name = 'ActivationBlockedError';
    this.missing = missing;
  }
}

/** Legacy personal Messenger remains unsupported; direct linked-device connections use a separate type. */
export function initialStatusFor(type: AccountType): ConnectionStatus {
  if (type === 'WHATSAPP_MESSENGER_PERSONAL') return 'UNSUPPORTED_OFFICIAL_INTEGRATION';
  return type === 'WHATSAPP_LINKED_DEVICE' ? 'LINKED_DEVICE_CONNECTING' : 'DRAFT';
}

export type ActivationEvidence = {
  accountType: AccountType;
  strictQr: boolean;
  authorized: boolean;
  qrGate: 'PASSED' | 'FAILED' | 'NOT_APPLICABLE';
  phoneNumberKnown: boolean;
  webhookVerified: boolean;
  webhookSubscribed: boolean;
  apiCheckOkAt: Date | null;
  firstEventOrOfficialVerificationAt: Date | null;
};

/** `ACTIVE` needs ALL evidence. QR_CONFIRMED alone never proves that webhooks arrive. */
export function evaluateActivation(e: ActivationEvidence, now: Date, maxApiCheckAgeMs = 15 * 60_000): { ok: true } | { ok: false; missing: string[] } {
  const missing: string[] = [];
  if (e.accountType === 'WHATSAPP_MESSENGER_PERSONAL' || e.accountType === 'WHATSAPP_LINKED_DEVICE') missing.push('UNSUPPORTED_ACCOUNT_TYPE');
  if (!e.authorized) missing.push('NOT_AUTHORIZED');
  const needsQr = e.accountType === 'WHATSAPP_BUSINESS_APP_COEXISTENCE' || (e.strictQr && e.accountType === 'WHATSAPP_BUSINESS_PLATFORM');
  if (needsQr && e.qrGate !== 'PASSED') missing.push('QR_GATE_NOT_PASSED');
  if (!e.phoneNumberKnown) missing.push('PHONE_NUMBER_UNKNOWN');
  if (!e.webhookVerified) missing.push('WEBHOOK_NOT_VERIFIED');
  if (!e.webhookSubscribed) missing.push('WEBHOOK_NOT_SUBSCRIBED');
  if (!e.apiCheckOkAt || now.getTime() - e.apiCheckOkAt.getTime() > maxApiCheckAgeMs) missing.push('API_CHECK_MISSING_OR_STALE');
  if (!e.firstEventOrOfficialVerificationAt) missing.push('NO_EVENT_EVIDENCE');
  return missing.length === 0 ? { ok: true } : { ok: false, missing };
}

/** Pure transition guard. Returns the target status or throws; ACTIVE additionally requires full evidence. */
export function applyTransition(from: ConnectionStatus, to: ConnectionStatus, evidence?: { data: ActivationEvidence; now: Date }): ConnectionStatus {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
  if (to === 'ACTIVE') {
    if (!evidence) throw new ActivationBlockedError(['NO_EVIDENCE_PROVIDED']);
    const r = evaluateActivation(evidence.data, evidence.now);
    if (!r.ok) throw new ActivationBlockedError(r.missing);
  }
  return to;
}
