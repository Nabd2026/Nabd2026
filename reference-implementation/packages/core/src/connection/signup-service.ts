import { QR_NOT_AVAILABLE_MESSAGE_AR, parseEmbeddedSignupMessage, qrGate } from '../meta/embedded-signup.ts';
import { MetaApiError, type GraphClient } from '../meta/graph-client.ts';
import { encryptSecret, type Envelope, type Keyring } from '../security/envelope.ts';
import { applyTransition, evaluateActivation, type AccountType, type ActivationEvidence, type ConnectionStatus } from './state-machine.ts';

export type AttemptRow = { id: string; tenantId: string; userId: string; connectionId: string; expiresAt: Date; usedAt: Date | null };
export type ConnectionRow = { id: string; tenantId: string; accountType: AccountType; status: ConnectionStatus; strictQr: boolean };
export type ConnectionPatch = Partial<{
  status: ConnectionStatus; wabaId: string; phoneNumberId: string | null; businessId: string | null; displayPhoneNumber: string | null;
  accessTokenEnc: Envelope | null; tokenExpiresAt: Date | null; webhookSubscribed: boolean; webhookVerifiedAt: Date; apiCheckOkAt: Date;
  qrGate: 'PASSED' | 'FAILED' | 'NOT_APPLICABLE'; historySyncState: 'REQUESTED'; lastErrorCode: string | null;
}>;

export interface ConnectionRepo {
  getAttempt(id: string): Promise<AttemptRow | null>;
  /** Atomic single-use: `UPDATE … SET used_at=$now WHERE id=$1 AND used_at IS NULL` → true only for the first caller. */
  consumeAttempt(id: string, now: Date): Promise<boolean>;
  getConnection(id: string): Promise<ConnectionRow | null>;
  patchConnection(id: string, patch: ConnectionPatch): Promise<void>;
  getEvidence(connectionId: string): Promise<ActivationEvidence | null>;
  audit(a: { tenantId: string; action: string; entityId: string; metadata?: Record<string, unknown> }): Promise<void>;
}
export type GraphPort = Pick<GraphClient, 'exchangeCode' | 'subscribeApp' | 'getPhoneNumber' | 'requestCoexistenceSync'>;

export type SignupFailure = 'ATTEMPT_INVALID' | 'ATTEMPT_EXPIRED' | 'ATTEMPT_USED' | 'UNSUPPORTED_ACCOUNT_TYPE' | 'NOT_FINISHED' | 'CANCELLED' | 'FAILED'
  | 'AMBIGUOUS_ACCOUNTS' | 'OFFICIAL_QR_NOT_AVAILABLE' | 'MISSING_CODE' | 'META_ERROR';
export type SignupResult = { ok: true; connectionId: string; status: ConnectionStatus; coexistence: boolean } | { ok: false; reason: SignupFailure; messageAr?: string };
const fail = (reason: SignupFailure, messageAr?: string): SignupResult => ({ ok: false, reason, ...(messageAr ? { messageAr } : {}) });

/**
 * Server side of Embedded Signup v5. The browser only forwards (attemptId, code, raw popup event); EVERYTHING is re-validated here.
 * Order matters: single-use attempt → parse event → QR gate (BEFORE touching the code/token) → exchange → encrypt → subscribe → verify → VERIFYING.
 * The connection never becomes ACTIVE here: ACTIVE needs webhook + first-event evidence (see activateIfReady).
 */
export async function completeEmbeddedSignup(
  deps: { repo: ConnectionRepo; graph: GraphPort; keyring: Keyring; clock: () => Date },
  input: { attemptId: string; tenantId: string; userId: string; code: string | null; signupEvent: unknown },
): Promise<SignupResult> {
  const { repo, graph } = deps;
  const now = deps.clock();
  const attempt = await repo.getAttempt(input.attemptId);
  if (!attempt || attempt.tenantId !== input.tenantId || attempt.userId !== input.userId) return fail('ATTEMPT_INVALID');
  if (attempt.expiresAt.getTime() <= now.getTime()) return fail('ATTEMPT_EXPIRED');
  const conn = await repo.getConnection(attempt.connectionId);
  if (!conn || conn.tenantId !== input.tenantId) return fail('ATTEMPT_INVALID');
  if (conn.accountType === 'WHATSAPP_MESSENGER_PERSONAL') return fail('UNSUPPORTED_ACCOUNT_TYPE');
  if (conn.status !== 'EMBEDDED_SIGNUP_STARTED') return fail('ATTEMPT_INVALID');
  if (!(await repo.consumeAttempt(attempt.id, now))) return fail('ATTEMPT_USED');

  const audit = (action: string, metadata: Record<string, unknown> = {}) => repo.audit({ tenantId: conn.tenantId, action, entityId: conn.id, metadata });
  const parsed = parseEmbeddedSignupMessage(input.signupEvent);
  const stop = async (status: ConnectionStatus, reason: SignupFailure, code: string | null = null, messageAr?: string): Promise<SignupResult> => {
    await repo.patchConnection(conn.id, { status: applyTransition(conn.status, status), lastErrorCode: code });
    await audit(`SIGNUP_${reason}`, { code });
    return fail(reason, messageAr);
  };

  if (parsed.kind === 'IGNORED') return fail('NOT_FINISHED');
  if (parsed.kind === 'CANCEL') return stop('CANCELLED', 'CANCELLED');
  if (parsed.kind === 'ERROR') return stop('FAILED', 'FAILED', parsed.errorId ?? 'ES_ERROR');
  if (parsed.kind === 'AMBIGUOUS') return stop('FAILED', 'AMBIGUOUS_ACCOUNTS', 'MULTIPLE_MESSAGING_ACCOUNTS');

  const gate = qrGate(parsed);
  const qrRequired = conn.strictQr || conn.accountType === 'WHATSAPP_BUSINESS_APP_COEXISTENCE';
  if (!gate.ok && qrRequired) { // never touch the authorization code: nothing is stored, no token is requested
    await repo.patchConnection(conn.id, { qrGate: 'FAILED' });
    return stop('OFFICIAL_QR_NOT_AVAILABLE', 'OFFICIAL_QR_NOT_AVAILABLE', null, QR_NOT_AVAILABLE_MESSAGE_AR);
  }
  if (!input.code) return stop('FAILED', 'MISSING_CODE', 'MISSING_CODE');

  try {
    const { accessToken, expiresInSec } = await graph.exchangeCode(input.code);
    const aad = `tenant:${conn.tenantId}:connection:${conn.id}:access_token`;
    await repo.patchConnection(conn.id, {
      status: applyTransition('EMBEDDED_SIGNUP_STARTED', 'META_AUTHORIZED'), wabaId: parsed.wabaId, phoneNumberId: parsed.phoneNumberId, businessId: parsed.businessId,
      accessTokenEnc: encryptSecret(accessToken, deps.keyring, aad), tokenExpiresAt: expiresInSec ? new Date(now.getTime() + expiresInSec * 1000) : null,
      qrGate: gate.ok ? 'PASSED' : 'NOT_APPLICABLE', lastErrorCode: null,
    });
    await repo.patchConnection(conn.id, { status: applyTransition('META_AUTHORIZED', 'QR_CONFIRMED') });
    await graph.subscribeApp(parsed.wabaId, accessToken);
    await repo.patchConnection(conn.id, { status: applyTransition('QR_CONFIRMED', 'WEBHOOK_SUBSCRIBED'), webhookSubscribed: true, webhookVerifiedAt: deps.clock() });
    if (parsed.phoneNumberId) {
      const phone = await graph.getPhoneNumber(parsed.phoneNumberId, accessToken);
      await repo.patchConnection(conn.id, { displayPhoneNumber: phone.displayPhoneNumber, apiCheckOkAt: deps.clock() });
      if (parsed.coexistence) { // contacts + history: requested once, within 24h. A failure here must NOT fail the connection.
        try {
          await graph.requestCoexistenceSync(parsed.phoneNumberId, accessToken, 'smb_app_state_sync');
          await graph.requestCoexistenceSync(parsed.phoneNumberId, accessToken, 'history');
          await repo.patchConnection(conn.id, { historySyncState: 'REQUESTED' });
        } catch { await repo.patchConnection(conn.id, { lastErrorCode: 'SYNC_REQUEST_FAILED' }); await audit('COEXISTENCE_SYNC_REQUEST_FAILED'); }
      }
    }
    await repo.patchConnection(conn.id, { status: applyTransition('WEBHOOK_SUBSCRIBED', 'VERIFYING') });
    await audit('SIGNUP_COMPLETED', { coexistence: parsed.coexistence });
    return { ok: true, connectionId: conn.id, status: 'VERIFYING', coexistence: parsed.coexistence };
  } catch (e) {
    const code = e instanceof MetaApiError ? String(e.code ?? e.httpStatus ?? 'META_ERROR') : 'UNEXPECTED';
    // The state machine only allows FAILED from some states; clear any stored token so a failed attempt leaves nothing behind.
    const cur = (await repo.getConnection(conn.id))?.status ?? conn.status;
    await repo.patchConnection(conn.id, { accessTokenEnc: null, tokenExpiresAt: null, lastErrorCode: code, status: applyTransition(cur, 'FAILED') });
    await audit('SIGNUP_META_ERROR', { code });
    return fail(e instanceof MetaApiError ? 'META_ERROR' : 'FAILED');
  }
}

/** The ONLY path to ACTIVE: every piece of evidence must be present and fresh. */
export async function activateIfReady(repo: ConnectionRepo, connectionId: string, now: Date): Promise<{ ok: true } | { ok: false; missing: string[] }> {
  const [conn, evidence] = [await repo.getConnection(connectionId), await repo.getEvidence(connectionId)];
  if (!conn || !evidence) return { ok: false, missing: ['NO_CONNECTION'] };
  const r = evaluateActivation(evidence, now);
  if (!r.ok) return r;
  await repo.patchConnection(connectionId, { status: applyTransition(conn.status, 'ACTIVE', { data: evidence, now }) });
  await repo.audit({ tenantId: conn.tenantId, action: 'CONNECTION_ACTIVATED', entityId: connectionId });
  return { ok: true };
}
