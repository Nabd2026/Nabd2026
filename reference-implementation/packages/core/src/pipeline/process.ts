import { applyTransition, canTransition, type ConnectionStatus } from '../connection/state-machine.ts';
import { evaluateKeywordRule } from '../engine/keyword.ts';
import { buildRuleContext } from '../engine/context.ts';
import { evaluateRule, type Priority } from '../engine/rules.ts';
import { classifyMetaError } from '../meta/errors.ts';
import { normalizeDeliveryStatus, parseWebhookPayload, type NormalizedEvent } from '../meta/webhook-parser.ts';
import { decideAction } from '../policy/outbound.ts';
import type { AnalysisOutcome, ConnectionRef, DomainStore, MessageAnalyzer, WebhookEventStore } from './ports.ts';

export type TenantSettings = { outboundEnabled: boolean; aiMode: 'OFF' | 'ON_MATCH' };
export type ProcessDeps = {
  store: DomainStore; webhookEvents: WebhookEventStore; clock: () => Date;
  settings: (tenantId: string) => Promise<TenantSettings>; analyzer?: MessageAnalyzer; maxAttempts?: number;
};
export type ProcessSummary = {
  events: number; messagesStored: number; duplicates: number; echoes: number; historyStored: number; matches: number;
  actionsExecuted: number; actionsDenied: number; approvalsRequested: number; aiFailures: number; unmatchedConnection: number; problems: string[];
};

const DEAD_STATUSES = new Set<ConnectionStatus>(['DISCONNECTED', 'CANCELLED', 'EXPIRED', 'NOT_ELIGIBLE', 'OFFICIAL_QR_NOT_AVAILABLE', 'UNSUPPORTED_OFFICIAL_INTEGRATION', 'FAILED']);

/**
 * Worker entry point: explodes ONE stored webhook into domain records. Everything here is idempotent
 * (unique provider ids, unique match per rule+message, unique action keys), so a retry after a crash is always safe.
 */
export async function processWebhookEvent(deps: ProcessDeps, webhookEventId: string): Promise<ProcessSummary> {
  const { store } = deps;
  const summary: ProcessSummary = {
    events: 0, messagesStored: 0, duplicates: 0, echoes: 0, historyStored: 0, matches: 0, actionsExecuted: 0, actionsDenied: 0,
    approvalsRequested: 0, aiFailures: 0, unmatchedConnection: 0, problems: [],
  };
  const row = await deps.webhookEvents.load(webhookEventId);
  if (!row) throw new Error(`WEBHOOK_EVENT_NOT_FOUND:${webhookEventId}`);
  await deps.webhookEvents.markProcessing(row.id);

  let body: unknown;
  try { body = JSON.parse(row.rawBody); } catch {
    await deps.webhookEvents.markEventFailed(row.id, 'INVALID_JSON', true);
    summary.problems.push('INVALID_JSON');
    return summary;
  }

  try {
    const parsed = parseWebhookPayload(body);
    summary.problems.push(...parsed.problems);
    for (const ev of parsed.events) {
      summary.events++;
      const conn = (ev.phoneNumberId ? await store.findConnectionByPhoneNumberId(ev.phoneNumberId) : null) ?? (await store.findConnectionByWabaId(ev.wabaId));
      if (!conn) {
        summary.unmatchedConnection++;
        await store.appendAudit({ tenantId: null, action: 'WEBHOOK_UNMATCHED_CONNECTION', entity: 'webhook_event', entityId: row.id, metadata: { field: ev.field, kind: ev.kind } });
        continue;
      }
      if (DEAD_STATUSES.has(conn.status)) {
        await store.appendAudit({ tenantId: conn.tenantId, action: 'EVENT_FOR_INACTIVE_CONNECTION', entity: 'connection', entityId: conn.id, metadata: { status: conn.status, kind: ev.kind } });
        continue;
      }
      await store.recordFirstEvent(conn.id, deps.clock());
      await handle(deps, summary, conn, ev, row.id);
    }
    await deps.webhookEvents.markCompleted(row.id, { ...summary });
    return summary;
  } catch (e) {
    await deps.webhookEvents.markEventFailed(row.id, e instanceof Error ? e.message.slice(0, 300) : 'UNKNOWN', row.attempts + 1 >= (deps.maxAttempts ?? 8));
    throw e; // the queue retries with backoff
  }
}

async function handle(deps: ProcessDeps, s: ProcessSummary, conn: ConnectionRef, ev: NormalizedEvent, webhookEventId: string): Promise<void> {
  const { store } = deps;
  const now = deps.clock();
  const audit = (action: string, entity: string, entityId: string | null, metadata: Record<string, unknown> = {}) =>
    store.appendAudit({ tenantId: conn.tenantId, action, entity, entityId, metadata });

  switch (ev.kind) {
    case 'MESSAGE': return handleInbound(deps, s, conn, ev, webhookEventId);

    case 'ECHO': { // sent by the business from the Business app: a RECORD. Never opens the 24h window, never alerts.
      const { contact } = await store.resolveContact(conn.tenantId, ev.recipient, now);
      const conv = await store.upsertConversation(conn.tenantId, conn.id, contact.id, ev.providerTimestamp ?? now, { customerInbound: false });
      const ins = await store.insertMessage({
        tenantId: conn.tenantId, connectionId: conn.id, conversationId: conv.id, contactId: contact.id, providerMessageId: ev.providerMessageId,
        direction: 'OUTBOUND', origin: 'BUSINESS_APP_ECHO', messageType: ev.messageType, text: ev.text, providerTimestamp: ev.providerTimestamp,
        receivedAt: now, isHistorical: false, deliveryStatus: null, viaAd: false,
      });
      if (ins.duplicate) s.duplicates++; else s.echoes++;
      return;
    }

    case 'HISTORY_MESSAGE': { // one-time sync (≤180 days): records only, no automations, no notifications, no unread counts
      const { contact } = await store.resolveContact(conn.tenantId, ev.identity, now);
      const conv = await store.upsertConversation(conn.tenantId, conn.id, contact.id, ev.providerTimestamp ?? now, { customerInbound: false });
      const ins = await store.insertMessage({
        tenantId: conn.tenantId, connectionId: conn.id, conversationId: conv.id, contactId: contact.id, providerMessageId: ev.providerMessageId,
        direction: ev.direction, origin: 'HISTORY_SYNC', messageType: ev.messageType, text: ev.text, providerTimestamp: ev.providerTimestamp,
        receivedAt: now, isHistorical: true, deliveryStatus: normalizeDeliveryStatus(ev.deliveryStatus), viaAd: false,
      });
      if (ins.duplicate) s.duplicates++; else s.historyStored++;
      return;
    }

    case 'HISTORY_SYNC':
      await store.recordHistorySync(conn.id, { declined: ev.declined, phase: ev.phase, chunkOrder: ev.chunkOrder, progress: ev.progress });
      return;

    case 'CONTACT_SYNC':
      await store.resolveContact(conn.tenantId, ev.identity, now);
      return;

    case 'STATUS': {
      await store.applyStatus(conn.id, ev.providerMessageId, ev.status, ev.providerTimestamp, { pricing: ev.pricing, errorCode: ev.errors[0]?.code ?? null });
      if (ev.status === 'failed') {
        const code = ev.errors[0]?.code ?? null;
        await audit('MESSAGE_DELIVERY_FAILED', 'message', ev.providerMessageId, { code });
        if (classifyMetaError({ code }).category === 'REAUTH' && canTransition(conn.status, 'REAUTH_REQUIRED')) {
          await store.setConnectionStatus(conn.id, applyTransition(conn.status, 'REAUTH_REQUIRED'), 'META_AUTH_ERROR');
        }
      }
      return;
    }

    case 'ACCOUNT_LIFECYCLE':
      if (ev.lifecycle === 'OFFBOARDED' && canTransition(conn.status, 'OFFBOARDED')) {
        await store.setConnectionStatus(conn.id, applyTransition(conn.status, 'OFFBOARDED'), 'META_ACCOUNT_OFFBOARDED');
      } else if (ev.lifecycle === 'RECONNECTED' && conn.status === 'OFFBOARDED') {
        const pending = applyTransition('OFFBOARDED', 'RECONNECT_PENDING');
        await store.setConnectionStatus(conn.id, applyTransition(pending, 'VERIFYING'), 'META_ACCOUNT_RECONNECTED'); // ACTIVE still needs full evidence
      }
      await audit('ACCOUNT_LIFECYCLE', 'connection', conn.id, { lifecycle: ev.lifecycle });
      return;

    case 'USER_PREFERENCE': {
      if (ev.category !== 'marketing_messages' || (ev.value !== 'stop' && ev.value !== 'resume')) return;
      const { contact } = await store.resolveContact(conn.tenantId, ev.identity, now);
      await store.setMarketingPreference(contact.id, ev.value === 'stop' ? 'OPTED_OUT' : 'OPTED_IN');
      return;
    }

    case 'USER_ID_UPDATE': { // BSUID rotation: attach the new id to the SAME contact
      const { contact, conflict } = await store.resolveContact(conn.tenantId, ev.identity, now);
      await audit('BSUID_UPDATED', 'contact', contact.id, { conflict });
      return;
    }

    case 'OPERATIONAL':
    case 'UNKNOWN':
      await audit(ev.kind === 'UNKNOWN' ? 'WEBHOOK_UNKNOWN_EVENT' : 'WEBHOOK_OPERATIONAL_EVENT', 'webhook_event', webhookEventId, { field: ev.field, ...(ev.kind === 'UNKNOWN' ? { reason: ev.reason } : {}) });
      return;
  }
}

async function handleInbound(deps: ProcessDeps, s: ProcessSummary, conn: ConnectionRef, ev: Extract<NormalizedEvent, { kind: 'MESSAGE' }>, _webhookEventId: string): Promise<void> {
  const { store } = deps;
  const now = deps.clock();
  const { contact, conflict } = await store.resolveContact(conn.tenantId, ev.identity, now);
  if (conflict) await store.appendAudit({ tenantId: conn.tenantId, action: 'IDENTITY_CONFLICT', entity: 'contact', entityId: contact.id, metadata: {} });
  const conv = await store.upsertConversation(conn.tenantId, conn.id, contact.id, ev.providerTimestamp ?? now, { customerInbound: true });
  const ins = await store.insertMessage({
    tenantId: conn.tenantId, connectionId: conn.id, conversationId: conv.id, contactId: contact.id, providerMessageId: ev.providerMessageId,
    direction: 'INBOUND', origin: 'CUSTOMER', messageType: ev.messageType, text: ev.text, providerTimestamp: ev.providerTimestamp,
    receivedAt: now, isHistorical: false, deliveryStatus: null, viaAd: ev.viaAd,
  });
  if (ins.duplicate) s.duplicates++; else s.messagesStored++;
  // NOTE: no early return on duplicates: a retry after a crash must still finish matching/actions (they are idempotent).

  if (contact.isBlocked) { await store.appendAudit({ tenantId: conn.tenantId, action: 'MATCH_SKIPPED_BLOCKED_CONTACT', entity: 'message', entityId: ins.id, metadata: {} }); return; }
  if (!ev.text) return;

  const settings = await deps.settings(conn.tenantId);
  const rules = await store.loadActiveRules(conn.tenantId, conn.id);
  for (const rule of rules) {
    const km = evaluateKeywordRule(ev.text, rule.keyword);
    if (!km.matched) continue;
    const existing = await store.getMatch(rule.id, ins.id);
    if (existing?.actionsCompleted) continue; // fully processed before: no second AI call, no second alert

    let outcome: AnalysisOutcome | null = null;
    if (deps.analyzer && settings.aiMode === 'ON_MATCH') {
      try {
        outcome = await deps.analyzer.analyze({ tenantId: conn.tenantId, text: ev.text, intentHints: rule.keyword.intent ? [rule.keyword.intent] : [], ruleSummary: rule.name });
        await store.recordAiResult({ tenantId: conn.tenantId, messageId: ins.id, ruleId: rule.id, outcome });
      } catch (e) { // AI is optional: the deterministic engine keeps working
        s.aiFailures++;
        await store.appendAudit({ tenantId: conn.tenantId, action: 'AI_ANALYSIS_FAILED', entity: 'message', entityId: ins.id, metadata: { rule: rule.id, error: e instanceof Error ? e.name : 'UNKNOWN' } });
      }
    }
    const ai = outcome?.analysis ?? null;

    const ctx = buildRuleContext({
      text: ev.text, messageType: ev.messageType, direction: 'INBOUND', isHistorical: false, keywordIntent: rule.keyword.intent ?? null, match: km, ai,
      contact: { isBlocked: contact.isBlocked, optedOut: contact.marketingOptIn === 'OPTED_OUT', tags: contact.tags },
      ids: { connectionId: conn.id, conversationId: conv.id, ruleId: rule.id, radarId: rule.radarId }, now, timeZone: conn.timezone,
    });
    if (!evaluateRule(rule.definition, ctx).matched) continue;

    const match = existing ?? (await store.recordMatch({ tenantId: conn.tenantId, ruleId: rule.id, messageId: ins.id, matchScore: km.matchScore, matchType: km.matchType, explanation: km.explanation }));
    if (!existing) s.matches++;
    const alertPriority = rule.definition.actions.find((a) => a.type === 'CREATE_ALERT')?.priority;
    const priority: Priority = ai?.priority ?? alertPriority ?? 'MEDIUM';

    for (const [i, action] of rule.definition.actions.entries()) {
      const d = decideAction(action.type, { contactBlocked: contact.isBlocked, isHistorical: false, direction: 'INBOUND', tenantOutboundEnabled: settings.outboundEnabled, webhookEndpointValidated: false });
      if (!d.allow) {
        s.actionsDenied++;
        await store.appendAudit({ tenantId: conn.tenantId, action: 'ACTION_DENIED', entity: 'match', entityId: match.id, metadata: { type: action.type, reasons: d.reasons } });
        continue;
      }
      await store.executeAction({
        idempotencyKey: `${match.id}:${i}:${action.type}`, type: action.type, mode: d.requiresApproval ? 'REQUEST_APPROVAL' : 'EXECUTE',
        tenantId: conn.tenantId, connectionId: conn.id, conversationId: conv.id, contactId: contact.id, messageId: ins.id, matchId: match.id,
        priority: action.priority ?? priority, intent: ai?.intent ?? rule.keyword.intent ?? null,
        ...(action.tag ? { tag: action.tag } : {}), ...(action.userId ? { userId: action.userId } : {}),
        ...(action.templateId ? { templateId: action.templateId } : {}), ...(action.endpointId ? { endpointId: action.endpointId } : {}),
      });
      if (d.requiresApproval) s.approvalsRequested++; else s.actionsExecuted++;
    }
    await store.completeMatch(match.id);
  }
}
