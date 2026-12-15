import type { ConnectionStatus } from '../connection/state-machine.ts';
import { MetaApiError, type GraphClient } from '../meta/graph-client.ts';
import type { ContactIdentity } from '../meta/identity.ts';
import { checkOutbound, defaultMaxMps, type OutboundDecision } from '../policy/outbound.ts';
import { backoffDelayMs } from '../resilience/index.ts';
import type { TemplateCategory } from '../meta/templates.ts';
import { buildCloudApiPayload, contentSha256, validateOutboundContent, type OutboundContent } from './payload.ts';

export const OUTBOUND_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'QUEUED', 'SENT', 'FAILED', 'CANCELLED'] as const;
export type OutboundStatus = (typeof OUTBOUND_STATUSES)[number];
export type OutboundOrigin = 'HUMAN' | 'AUTOMATION' | 'AI';

export type { TemplateCategory };
export type OutboundRecord = {
  id: string; tenantId: string; connectionId: string; conversationId: string; contactId: string; idempotencyKey: string;
  content: OutboundContent; origin: OutboundOrigin; templateCategory: TemplateCategory | null; templateApproved: boolean;
  status: OutboundStatus; approvedBy: string | null; approvedContentSha256: string | null; attempts: number; nextAttemptAt: Date | null;
  providerMessageId: string | null; lastErrorCode: string | null; createdBy: string | null; estimatedCostMinor: number | null;
};
export type NewOutbound = Pick<OutboundRecord, 'tenantId' | 'connectionId' | 'conversationId' | 'contactId' | 'idempotencyKey' | 'content' | 'origin' | 'templateCategory' | 'templateApproved' | 'status' | 'createdBy' | 'estimatedCostMinor'>;
export type OutboundPatch = Partial<Omit<OutboundRecord, 'id' | 'tenantId'>>;

export type SendContext = {
  connection: { status: ConnectionStatus; isCoexistence: boolean; phoneNumberId: string | null; accessToken: string | null };
  recipient: { identity: ContactIdentity; isBlocked: boolean; marketingOptIn: 'OPTED_IN' | 'OPTED_OUT' | 'UNKNOWN'; lastCustomerInboundAt: Date | null };
  tenantOutboundEnabled: boolean; preferBsuid: boolean; sentLastSecond: number; budget?: { limitMinor: number; usedMinor: number; estimateMinor: number };
};
export interface OutboundRepo {
  /** Unique on idempotencyKey: a repeated request returns the SAME record. */
  create(r: NewOutbound): Promise<{ id: string; duplicate: boolean }>;
  get(id: string): Promise<OutboundRecord | null>;
  update(id: string, patch: OutboundPatch): Promise<void>;
  /** Loads connection/recipient/tenant facts; decrypts the access token IN MEMORY ONLY. */
  context(r: OutboundRecord): Promise<SendContext | null>;
}

function evaluate(rec: OutboundRecord, ctx: SendContext, now: Date): OutboundDecision {
  return checkOutbound({
    now, tenantOutboundEnabled: ctx.tenantOutboundEnabled, preferBsuid: ctx.preferBsuid,
    connection: { status: ctx.connection.status, isCoexistence: ctx.connection.isCoexistence }, recipient: ctx.recipient,
    message: { kind: rec.content.kind, ...(rec.templateCategory ? { templateCategory: rec.templateCategory } : {}), templateApproved: rec.templateApproved, origin: rec.origin },
    // The CURRENT hash is recomputed from the stored content: editing the row after approval is detected, never trusted.
    approval: { approvedByUserId: rec.approvedBy, approvedContentSha256: rec.approvedContentSha256, currentContentSha256: contentSha256(rec.content) },
    ...(ctx.budget ? { budget: ctx.budget } : {}), rate: { sentLastSecond: ctx.sentLastSecond, maxPerSecond: defaultMaxMps(ctx.connection.isCoexistence) },
  });
}

export type TemplateLookup = (connectionId: string, content: Extract<OutboundContent, { kind: 'TEMPLATE' }>) => Promise<{ approved: boolean; category: TemplateCategory | null; bodyParamCount: number } | null>;

export type RequestInput = {
  tenantId: string; connectionId: string; conversationId: string; contactId: string; idempotencyKey: string; content: unknown;
  origin: OutboundOrigin; templateCategory?: TemplateCategory; templateApproved?: boolean; createdBy: string | null; estimatedCostMinor?: number;
};
export type RequestResult =
  | { ok: true; id: string; duplicate: boolean; status: OutboundStatus; contentSha256: string; preview: OutboundDecision | null }
  | { ok: false; errors: string[] };

/** A human-typed message is APPROVED by definition; anything from AI/automation waits in PENDING_APPROVAL. `preview` tells the UI WHY something would be blocked. */
export async function requestOutbound(deps: { repo: OutboundRepo; clock: () => Date; templateLookup?: TemplateLookup }, i: RequestInput): Promise<RequestResult> {
  const v = validateOutboundContent(i.content);
  if (!v.ok) return { ok: false, errors: v.errors };
  if (!/^[A-Za-z0-9:_-]{8,128}$/.test(i.idempotencyKey)) return { ok: false, errors: ['idempotencyKey must be 8..128 safe characters'] };
  let templateApproved = i.templateApproved ?? false;
  let templateCategory: TemplateCategory | null = i.templateCategory ?? null;
  if (v.value.kind === 'TEMPLATE' && deps.templateLookup) { // the registry synced from Meta wins over anything the caller claims
    const info = await deps.templateLookup(i.connectionId, v.value);
    if (!info) return { ok: false, errors: ['TEMPLATE_UNKNOWN'] };
    if (v.value.bodyParams.length !== info.bodyParamCount) return { ok: false, errors: [`TEMPLATE_PARAM_COUNT:${info.bodyParamCount}`] };
    templateApproved = info.approved; templateCategory = info.category;
  }
  const created = await deps.repo.create({
    tenantId: i.tenantId, connectionId: i.connectionId, conversationId: i.conversationId, contactId: i.contactId, idempotencyKey: i.idempotencyKey,
    content: v.value, origin: i.origin, templateCategory, templateApproved,
    status: i.origin === 'HUMAN' ? 'APPROVED' : 'PENDING_APPROVAL', createdBy: i.createdBy, estimatedCostMinor: i.estimatedCostMinor ?? null,
  });
  const rec = await deps.repo.get(created.id);
  const ctx = rec ? await deps.repo.context(rec) : null;
  return { ok: true, id: created.id, duplicate: created.duplicate, status: rec?.status ?? 'PENDING_APPROVAL', contentSha256: contentSha256(v.value), preview: rec && ctx ? evaluate(rec, ctx, deps.clock()) : null };
}

export type ApproveResult = { ok: true; status: 'APPROVED' } | { ok: false; reason: 'NOT_FOUND' | 'FORBIDDEN' | 'NOT_PENDING' | 'STALE_CONTENT' | 'SELF_APPROVAL' };

/** The approver must have SEEN the exact content: `contentSha256Seen` is the hash the UI displayed. Any difference ⇒ STALE_CONTENT. */
export async function approveOutbound(deps: { repo: OutboundRepo }, i: { id: string; approverUserId: string; approverCan: boolean; contentSha256Seen: string; fourEyes?: boolean }): Promise<ApproveResult> {
  const rec = await deps.repo.get(i.id);
  if (!rec) return { ok: false, reason: 'NOT_FOUND' };
  if (!i.approverCan) return { ok: false, reason: 'FORBIDDEN' };
  if (rec.status !== 'PENDING_APPROVAL') return { ok: false, reason: 'NOT_PENDING' };
  const hash = contentSha256(rec.content);
  if (hash !== i.contentSha256Seen) return { ok: false, reason: 'STALE_CONTENT' };
  if (i.fourEyes && rec.createdBy === i.approverUserId) return { ok: false, reason: 'SELF_APPROVAL' };
  await deps.repo.update(i.id, { status: 'APPROVED', approvedBy: i.approverUserId, approvedContentSha256: hash, lastErrorCode: null });
  return { ok: true, status: 'APPROVED' };
}

export type OutboundDispatchResult = { status: 'SENT'; providerMessageId: string } | { status: 'DEFERRED' | 'RETRY' | 'FAILED' | 'SKIPPED'; reason: string };
export type OutboundDispatchDeps = { repo: OutboundRepo; graph: Pick<GraphClient, 'sendMessage'>; clock: () => Date; maxAttempts?: number; rng?: () => number };

/**
 * Sends ONE approved message. Customer-facing duplicates are worse than a delayed message, so:
 *  - the record is marked "in flight" (QUEUED, no next attempt) BEFORE the network call; a crash afterwards is never auto-retried (an operator reviews it);
 *  - only DEFINITE transient failures (HTTP 429/5xx with a Meta response) are retried with backoff; a network error/timeout is AMBIGUOUS ⇒ FAILED:AMBIGUOUS_SEND.
 */
export async function dispatchOutbound(deps: OutboundDispatchDeps, id: string): Promise<OutboundDispatchResult> {
  const { repo } = deps;
  const now = deps.clock();
  const rec = await repo.get(id);
  if (!rec) return { status: 'SKIPPED', reason: 'NOT_FOUND' };
  if (rec.status !== 'APPROVED' && rec.status !== 'QUEUED') return { status: 'SKIPPED', reason: `STATUS_${rec.status}` };
  if (rec.status === 'QUEUED' && rec.nextAttemptAt === null) return { status: 'SKIPPED', reason: 'IN_FLIGHT' };
  if (rec.status === 'QUEUED' && rec.nextAttemptAt !== null && rec.nextAttemptAt.getTime() > now.getTime()) return { status: 'SKIPPED', reason: 'NOT_DUE' };

  const fail = async (code: string): Promise<OutboundDispatchResult> => { await repo.update(id, { status: 'FAILED', lastErrorCode: code }); return { status: 'FAILED', reason: code }; };
  const ctx = await repo.context(rec);
  if (!ctx || !ctx.connection.accessToken || !ctx.connection.phoneNumberId) return fail('CONNECTION_UNAVAILABLE');

  const decision = evaluate(rec, ctx, now);
  if (!decision.allowed) {
    if (decision.reasons.length === 1 && decision.reasons[0] === 'RATE_LIMITED') {
      await repo.update(id, { status: 'QUEUED', nextAttemptAt: new Date(now.getTime() + 1000) });
      return { status: 'DEFERRED', reason: 'RATE_LIMITED' };
    }
    await repo.update(id, { status: 'FAILED', lastErrorCode: decision.reasons[0] ?? 'NOT_ALLOWED' });
    return { status: 'FAILED', reason: decision.reasons.join(',') };
  }

  let payload: Record<string, unknown>;
  try { payload = buildCloudApiPayload(ctx.recipient.identity, rec.content, decision.addressing!); } catch { return fail('INVALID_PAYLOAD'); }

  const attempts = rec.attempts + 1;
  await repo.update(id, { status: 'QUEUED', attempts, nextAttemptAt: null }); // in flight
  try {
    const { messageId } = await deps.graph.sendMessage(ctx.connection.phoneNumberId, ctx.connection.accessToken, payload);
    await repo.update(id, { status: 'SENT', providerMessageId: messageId, lastErrorCode: null });
    return { status: 'SENT', providerMessageId: messageId };
  } catch (e) {
    if (!(e instanceof MetaApiError) || e.httpStatus === null) return fail('AMBIGUOUS_SEND');
    if (e.info.retryable && attempts < (deps.maxAttempts ?? 5)) {
      const delay = backoffDelayMs(attempts, { baseMs: 2000, maxMs: 120_000 }, deps.rng);
      await repo.update(id, { status: 'QUEUED', nextAttemptAt: new Date(now.getTime() + delay), lastErrorCode: String(e.code ?? e.httpStatus) });
      return { status: 'RETRY', reason: String(e.code ?? e.httpStatus) };
    }
    const c = e.info.category;
    return fail(c === 'WINDOW_CLOSED' ? 'WINDOW_CLOSED' : c === 'REAUTH' ? 'REAUTH_REQUIRED' : `${c}:${e.code ?? e.httpStatus}`);
  }
}
