import type { AIMessageAnalysis } from '../ai/schemas.ts';
import type { ConnectionStatus } from '../connection/state-machine.ts';
import type { KeywordRule } from '../engine/keyword.ts';
import type { ActionType, Priority, RuleDefinition } from '../engine/rules.ts';
import type { ContactIdentity } from '../meta/identity.ts';

/* ───────────── Gateway: authenticated payload → durable event + outbox, in ONE transaction ───────────── */
export type NewWebhookEvent = { payloadSha256: string; rawBody: string; wabaIds: string[]; phoneNumberIds: string[]; correlationId: string; receivedAt: Date };
export interface IngestTx {
  insertWebhookEvent(e: NewWebhookEvent): Promise<{ id: string; duplicate: boolean }>;
  insertOutbox(o: { topic: string; aggregateId: string; payload: Record<string, unknown>; availableAt: Date }): Promise<void>;
}
export interface IngestStore { withTransaction<T>(fn: (tx: IngestTx) => Promise<T>): Promise<T> }

/* ───────────── Transactional outbox: Postgres is the source of truth, Redis is only a delivery channel ───────────── */
export type OutboxRow = { id: string; topic: string; aggregateId: string; payload: Record<string, unknown>; attempts: number };
export interface OutboxStore {
  /** Postgres: SELECT … FOR UPDATE SKIP LOCKED + lease. Returns only due rows whose lease expired. */
  claimBatch(limit: number, leaseMs: number, now: Date): Promise<OutboxRow[]>;
  markDispatched(ids: string[], now: Date): Promise<void>;
  markFailed(id: string, error: string, nextAttemptAt: Date): Promise<void>;
}
export interface JobQueue { enqueue(queue: string, data: Record<string, unknown>, opts: { jobId: string }): Promise<void> }

export interface WebhookEventStore {
  load(id: string): Promise<{ id: string; rawBody: string; attempts: number } | null>;
  markProcessing(id: string): Promise<void>;
  markCompleted(id: string, summary: Record<string, unknown>): Promise<void>;
  markEventFailed(id: string, error: string, final: boolean): Promise<void>;
}

/* ───────────── Worker domain model ───────────── */
export type ConnectionRef = { id: string; tenantId: string; wabaId: string; phoneNumberId: string; status: ConnectionStatus; isCoexistence: boolean; displayPhoneNumber: string | null; timezone: string };
export type ContactRef = { id: string; tenantId: string; isBlocked: boolean; marketingOptIn: 'OPTED_IN' | 'OPTED_OUT' | 'UNKNOWN'; tags: string[]; identity: ContactIdentity };
export type ConversationRef = { id: string; tenantId: string; connectionId: string; contactId: string; lastCustomerInboundAt: Date | null };
export type NewMessage = {
  tenantId: string; connectionId: string; conversationId: string; contactId: string; providerMessageId: string;
  direction: 'INBOUND' | 'OUTBOUND'; origin: 'CUSTOMER' | 'BUSINESS_APP_ECHO' | 'HISTORY_SYNC'; messageType: string; text: string | null;
  providerTimestamp: Date | null; receivedAt: Date; isHistorical: boolean; deliveryStatus: string | null; viaAd: boolean;
};
export type ActiveRule = { id: string; name: string; radarId: string | null; version: number; keyword: KeywordRule; definition: RuleDefinition };

export type ActionExecution = {
  idempotencyKey: string; type: ActionType; mode: 'EXECUTE' | 'REQUEST_APPROVAL';
  tenantId: string; connectionId: string; conversationId: string; contactId: string; messageId: string; matchId: string;
  priority?: Priority; tag?: string; userId?: string; templateId?: string; endpointId?: string; intent?: string | null;
};

export type AnalysisOutcome = {
  analysis: AIMessageAnalysis;
  meta: { provider: string; model: string; promptVersion: string; usage: { inputTokens: number | null; outputTokens: number | null }; injectionSignals: string[]; redactionCounts: Record<string, number> };
};
export interface MessageAnalyzer {
  analyze(input: { tenantId: string; text: string; intentHints: string[]; ruleSummary: string }): Promise<AnalysisOutcome>;
}

export interface DomainStore {
  findConnectionByPhoneNumberId(phoneNumberId: string): Promise<ConnectionRef | null>;
  findConnectionByWabaId(wabaId: string): Promise<ConnectionRef | null>;
  /** Finds a contact by ANY identity key (BSUID or phone), enriches it with the others, flags (never auto-merges) conflicts. */
  resolveContact(tenantId: string, identity: ContactIdentity, now: Date): Promise<{ contact: ContactRef; created: boolean; conflict: boolean }>;
  upsertConversation(tenantId: string, connectionId: string, contactId: string, at: Date, touch: { customerInbound: boolean }): Promise<ConversationRef>;
  insertMessage(m: NewMessage): Promise<{ id: string; duplicate: boolean }>;
  applyStatus(connectionId: string, providerMessageId: string, status: string, at: Date | null,
    evidence?: { pricing: { billable: boolean | null; category: string | null; model: string | null } | null; errorCode: number | null }): Promise<{ applied: boolean }>;
  loadActiveRules(tenantId: string, connectionId: string): Promise<ActiveRule[]>;
  getMatch(ruleId: string, messageId: string): Promise<{ id: string; actionsCompleted: boolean } | null>;
  recordMatch(m: { tenantId: string; ruleId: string; messageId: string; matchScore: number; matchType: string | null; explanation: string[] }): Promise<{ id: string }>;
  completeMatch(matchId: string): Promise<void>;
  /** Must be idempotent per `idempotencyKey` (unique constraint). */
  executeAction(a: ActionExecution): Promise<void>;
  recordAiResult(r: { tenantId: string; messageId: string; ruleId: string; outcome: AnalysisOutcome }): Promise<void>;
  setConnectionStatus(connectionId: string, status: ConnectionStatus, reason: string): Promise<void>;
  recordFirstEvent(connectionId: string, at: Date): Promise<void>;
  setMarketingPreference(contactId: string, value: 'OPTED_IN' | 'OPTED_OUT'): Promise<void>;
  recordHistorySync(connectionId: string, info: { declined: boolean; phase: number | null; chunkOrder: number | null; progress: number | null }): Promise<void>;
  appendAudit(a: { tenantId: string | null; action: string; entity: string; entityId: string | null; metadata: Record<string, unknown> }): Promise<void>;
}
