import type { ConnectionStatus } from '../connection/state-machine.ts';
import { identityKeys, type ContactIdentity } from '../meta/identity.ts';
import type {
  ActionExecution, ActiveRule, AnalysisOutcome, ConnectionRef, ContactRef, ConversationRef, DomainStore, IngestStore, IngestTx,
  JobQueue, NewMessage, OutboxRow, OutboxStore, WebhookEventStore,
} from '../pipeline/ports.ts';

type EventRow = {
  id: string; payloadSha256: string; rawBody: string; wabaIds: string[]; phoneNumberIds: string[]; correlationId: string; receivedAt: Date;
  status: 'RECEIVED' | 'PROCESSING' | 'COMPLETED' | 'RETRYING' | 'FAILED'; attempts: number; error: string | null; summary: Record<string, unknown> | null;
};
type OutboxEntry = OutboxRow & { status: 'PENDING' | 'DISPATCHED'; availableAt: Date; leasedUntil: Date | null; lastError: string | null };
type StoredContact = ContactRef & { n: number };
type StoredMessage = NewMessage & { id: string };
type StoredRule = ActiveRule & { tenantId: string; connectionIds: string[] | null };
type Match = { id: string; tenantId: string; ruleId: string; messageId: string; matchScore: number; actionsCompleted: boolean };

const STATUS_RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3 };

/** In-memory implementation of EVERY port: used by tests and by `npm run dev:memory`. Postgres adapters implement the same ports. */
export class MemoryStore implements IngestStore, OutboxStore, WebhookEventStore, DomainStore {
  events = new Map<string, EventRow>();
  outbox: OutboxEntry[] = [];
  connections: ConnectionRef[] = [];
  firstEventAt = new Map<string, Date>();
  contacts = new Map<string, StoredContact>();
  conversations = new Map<string, ConversationRef>();
  messages: StoredMessage[] = [];
  rules: StoredRule[] = [];
  matches: Match[] = [];
  actions: ActionExecution[] = [];
  aiResults: { messageId: string; ruleId: string; outcome: AnalysisOutcome }[] = [];
  audits: { tenantId: string | null; action: string; entity: string; entityId: string | null; metadata: Record<string, unknown> }[] = [];
  historySyncs: { connectionId: string; declined: boolean; phase: number | null; chunkOrder: number | null; progress: number | null }[] = [];
  statusLog: { connectionId: string; status: ConnectionStatus; reason: string }[] = [];
  statusEvents: { connectionId: string; providerMessageId: string; status: string; pricing: unknown; errorCode: number | null }[] = [];
  /** Fault injection for resilience tests. */
  fail = { outboxInsert: false, completeMatchOnce: false };

  #seq = 0;
  #keyIndex = new Map<string, string>();
  #actionKeys = new Set<string>();
  #id = (p: string): string => `${p}-${++this.#seq}`;

  seedConnection(c: Partial<ConnectionRef> & { tenantId: string; phoneNumberId: string; wabaId: string }): ConnectionRef {
    const conn: ConnectionRef = { id: this.#id('cn'), status: 'ACTIVE', isCoexistence: true, displayPhoneNumber: null, timezone: 'Asia/Riyadh', ...c };
    this.connections.push(conn);
    return conn;
  }
  seedRule(r: Omit<StoredRule, 'id' | 'version' | 'radarId'> & Partial<Pick<StoredRule, 'id' | 'radarId'>>): StoredRule {
    const rule: StoredRule = { id: this.#id('ru'), version: 1, radarId: null, ...r };
    this.rules.push(rule);
    return rule;
  }

  /* ── IngestStore: snapshot/rollback gives the same atomicity as a SQL transaction ── */
  async withTransaction<T>(fn: (tx: IngestTx) => Promise<T>): Promise<T> {
    const snapEvents = new Map([...this.events].map(([k, v]) => [k, { ...v }] as const));
    const snapOutbox = this.outbox.map((o) => ({ ...o }));
    const snapSeq = this.#seq;
    const tx: IngestTx = {
      insertWebhookEvent: async (e) => {
        const dup = [...this.events.values()].find((x) => x.payloadSha256 === e.payloadSha256);
        if (dup) return { id: dup.id, duplicate: true };
        const id = this.#id('ev');
        this.events.set(id, { id, ...e, status: 'RECEIVED', attempts: 0, error: null, summary: null });
        return { id, duplicate: false };
      },
      insertOutbox: async (o) => {
        if (this.fail.outboxInsert) throw new Error('db down');
        this.outbox.push({ id: this.#id('ob'), topic: o.topic, aggregateId: o.aggregateId, payload: o.payload, attempts: 0, status: 'PENDING', availableAt: o.availableAt, leasedUntil: null, lastError: null });
      },
    };
    try { return await fn(tx); } catch (e) { this.events = snapEvents; this.outbox = snapOutbox; this.#seq = snapSeq; throw e; }
  }

  /* ── OutboxStore ── */
  async claimBatch(limit: number, leaseMs: number, now: Date): Promise<OutboxRow[]> {
    const due = this.outbox.filter((o) => o.status === 'PENDING' && o.availableAt.getTime() <= now.getTime() && (o.leasedUntil === null || o.leasedUntil.getTime() <= now.getTime())).slice(0, limit);
    for (const o of due) o.leasedUntil = new Date(now.getTime() + leaseMs);
    return due.map(({ id, topic, aggregateId, payload, attempts }) => ({ id, topic, aggregateId, payload, attempts }));
  }
  async markDispatched(ids: string[]): Promise<void> {
    for (const o of this.outbox) if (ids.includes(o.id)) { o.status = 'DISPATCHED'; o.leasedUntil = null; }
  }
  async markFailed(id: string, error: string, nextAttemptAt: Date): Promise<void> {
    const o = this.outbox.find((x) => x.id === id);
    if (o) { o.attempts += 1; o.availableAt = nextAttemptAt; o.leasedUntil = null; o.lastError = error; }
  }

  /* ── WebhookEventStore ── */
  async load(id: string) { const e = this.events.get(id); return e ? { id, rawBody: e.rawBody, attempts: e.attempts } : null; }
  async markProcessing(id: string): Promise<void> { const e = this.events.get(id); if (e) { e.status = 'PROCESSING'; e.attempts += 1; } }
  async markCompleted(id: string, summary: Record<string, unknown>): Promise<void> { const e = this.events.get(id); if (e) { e.status = 'COMPLETED'; e.summary = summary; } }
  async markEventFailed(id: string, error: string, final: boolean): Promise<void> { const e = this.events.get(id); if (e) { e.status = final ? 'FAILED' : 'RETRYING'; e.error = error; } }

  /* ── DomainStore ── */
  async findConnectionByPhoneNumberId(pn: string) { return this.connections.find((c) => c.phoneNumberId === pn) ?? null; }
  async findConnectionByWabaId(w: string) { return this.connections.find((c) => c.wabaId === w) ?? null; }

  async resolveContact(tenantId: string, identity: ContactIdentity, _now: Date) {
    const keys = identityKeys(identity);
    const hit = [...new Set(keys.map((k) => this.#keyIndex.get(`${tenantId}|${k}`)).filter((x): x is string => x !== undefined))].map((id) => this.contacts.get(id)!);
    let created = false;
    let contact: StoredContact;
    if (hit.length === 0) {
      contact = { id: this.#id('ct'), n: ++this.#seq, tenantId, isBlocked: false, marketingOptIn: 'UNKNOWN', tags: [], identity: { ...identity } };
      this.contacts.set(contact.id, contact);
      created = true;
    } else {
      contact = hit.sort((a, b) => a.n - b.n)[0]!; // oldest wins; conflicts are FLAGGED, never auto-merged
      const cur = contact.identity;
      contact.identity = {
        phone: identity.phone ?? cur.phone, bsuid: identity.bsuid ?? cur.bsuid, parentBsuid: identity.parentBsuid ?? cur.parentBsuid,
        username: identity.username ?? cur.username, displayName: identity.displayName ?? cur.displayName,
      };
    }
    for (const k of keys) if (!this.#keyIndex.has(`${tenantId}|${k}`)) this.#keyIndex.set(`${tenantId}|${k}`, contact.id); // old BSUIDs stay as aliases
    return { contact, created, conflict: hit.length > 1 };
  }

  async upsertConversation(tenantId: string, connectionId: string, contactId: string, at: Date, touch: { customerInbound: boolean }) {
    const key = `${tenantId}|${connectionId}|${contactId}`;
    let c = this.conversations.get(key);
    if (!c) { c = { id: this.#id('cv'), tenantId, connectionId, contactId, lastCustomerInboundAt: null }; this.conversations.set(key, c); }
    if (touch.customerInbound && (!c.lastCustomerInboundAt || at.getTime() > c.lastCustomerInboundAt.getTime())) c.lastCustomerInboundAt = at; // monotonic
    return c;
  }

  async insertMessage(m: NewMessage) {
    const dup = this.messages.find((x) => x.connectionId === m.connectionId && x.providerMessageId === m.providerMessageId);
    if (dup) return { id: dup.id, duplicate: true };
    const id = this.#id('ms');
    this.messages.push({ ...m, id });
    return { id, duplicate: false };
  }

  async applyStatus(connectionId: string, providerMessageId: string, status: string, _at?: Date | null, evidence?: { pricing: unknown; errorCode: number | null }) {
    this.statusEvents.push({ connectionId, providerMessageId, status, pricing: evidence?.pricing ?? null, errorCode: evidence?.errorCode ?? null });
    const m = this.messages.find((x) => x.connectionId === connectionId && x.providerMessageId === providerMessageId);
    if (!m) return { applied: false };
    const cur = m.deliveryStatus ?? '';
    const next = status === 'failed' ? (STATUS_RANK[cur] ? false : true) : (STATUS_RANK[status] ?? 0) > (STATUS_RANK[cur] ?? 0);
    if (next) m.deliveryStatus = status; // never regress read → delivered
    return { applied: next };
  }

  async loadActiveRules(tenantId: string, connectionId: string) {
    return this.rules.filter((r) => r.tenantId === tenantId && (r.connectionIds === null || r.connectionIds.includes(connectionId)));
  }
  async getMatch(ruleId: string, messageId: string) {
    const m = this.matches.find((x) => x.ruleId === ruleId && x.messageId === messageId);
    return m ? { id: m.id, actionsCompleted: m.actionsCompleted } : null;
  }
  async recordMatch(m: { tenantId: string; ruleId: string; messageId: string; matchScore: number }) {
    const existing = this.matches.find((x) => x.ruleId === m.ruleId && x.messageId === m.messageId);
    if (existing) return { id: existing.id };
    const row: Match = { id: this.#id('mt'), tenantId: m.tenantId, ruleId: m.ruleId, messageId: m.messageId, matchScore: m.matchScore, actionsCompleted: false };
    this.matches.push(row);
    return { id: row.id };
  }
  async completeMatch(matchId: string): Promise<void> {
    if (this.fail.completeMatchOnce) { this.fail.completeMatchOnce = false; throw new Error('simulated crash before completeMatch'); }
    const m = this.matches.find((x) => x.id === matchId);
    if (m) m.actionsCompleted = true;
  }
  async executeAction(a: ActionExecution): Promise<void> {
    if (this.#actionKeys.has(a.idempotencyKey)) return; // UNIQUE(idempotency_key)
    this.#actionKeys.add(a.idempotencyKey);
    this.actions.push(a);
    if (a.type === 'ADD_TAG' && a.tag && a.mode === 'EXECUTE') this.contacts.get(a.contactId)?.tags.push(a.tag);
  }
  async recordAiResult(r: { messageId: string; ruleId: string; outcome: AnalysisOutcome }): Promise<void> { this.aiResults.push({ messageId: r.messageId, ruleId: r.ruleId, outcome: r.outcome }); }
  async setConnectionStatus(connectionId: string, status: ConnectionStatus, reason: string): Promise<void> {
    const c = this.connections.find((x) => x.id === connectionId);
    if (c) c.status = status;
    this.statusLog.push({ connectionId, status, reason });
  }
  async recordFirstEvent(connectionId: string, at: Date): Promise<void> { if (!this.firstEventAt.has(connectionId)) this.firstEventAt.set(connectionId, at); }
  async setMarketingPreference(contactId: string, value: 'OPTED_IN' | 'OPTED_OUT'): Promise<void> { const c = this.contacts.get(contactId); if (c) c.marketingOptIn = value; }
  async recordHistorySync(connectionId: string, info: { declined: boolean; phase: number | null; chunkOrder: number | null; progress: number | null }): Promise<void> { this.historySyncs.push({ connectionId, ...info }); }
  async appendAudit(a: { tenantId: string | null; action: string; entity: string; entityId: string | null; metadata: Record<string, unknown> }): Promise<void> { this.audits.push(a); }
}

export class MemoryQueue implements JobQueue {
  jobs: { queue: string; data: Record<string, unknown>; jobId: string }[] = [];
  down = false;
  async enqueue(queue: string, data: Record<string, unknown>, opts: { jobId: string }): Promise<void> {
    if (this.down) throw new Error('ECONNREFUSED redis');
    if (this.jobs.some((j) => j.jobId === opts.jobId)) return; // idempotent by jobId, like BullMQ
    this.jobs.push({ queue, data, jobId: opts.jobId });
  }
}
