import assert from 'node:assert/strict';
import test from 'node:test';
import type { ConnectionRef, DomainStore } from '../pipeline/ports.ts';

export type ConformanceHarness = { store: DomainStore; tenantA: string; tenantB: string; connectionA: ConnectionRef; connectionB: ConnectionRef };
const T = new Date('2026-11-23T10:00:00Z');
const id = (over: Partial<{ phone: string | null; bsuid: string | null; username: string | null; displayName: string | null }>) =>
  ({ phone: null, bsuid: null, parentBsuid: null, username: null, displayName: null, ...over });
const msg = (c: ConnectionRef, conversationId: string, contactId: string, pid: string) => ({
  tenantId: c.tenantId, connectionId: c.id, conversationId, contactId, providerMessageId: pid, direction: 'INBOUND' as const, origin: 'CUSTOMER' as const,
  messageType: 'text', text: 'x', providerTimestamp: T, receivedAt: T, isHistorical: false, deliveryStatus: null, viaAd: false,
});

/**
 * Behavioural contract EVERY DomainStore must satisfy (MemoryStore today, the Postgres adapter in CI).
 * `make()` must return a FRESH, isolated store each time (new schema/transaction or truncated tables).
 */
export function runDomainStoreConformance(name: string, make: () => Promise<ConformanceHarness>): void {
  test(`[${name}] contacts: find by ANY key, enrich, alias after BSUID rotation, flag conflicts, isolate tenants`, async () => {
    const { store, tenantA, tenantB } = await make();
    const a = await store.resolveContact(tenantA, id({ bsuid: 'US.1', username: 'nb' }), T);
    assert.equal(a.created, true);
    const again = await store.resolveContact(tenantA, id({ bsuid: 'US.1' }), T);
    assert.deepEqual([again.created, again.contact.id], [false, a.contact.id]);
    const enriched = await store.resolveContact(tenantA, id({ bsuid: 'US.1', phone: '16505551234' }), T);
    assert.deepEqual([enriched.contact.id, enriched.contact.identity.phone, enriched.contact.identity.username], [a.contact.id, '16505551234', 'nb']);
    const rotated = await store.resolveContact(tenantA, id({ bsuid: 'US.2', phone: '16505551234' }), T);
    assert.deepEqual([rotated.contact.id, rotated.contact.identity.bsuid], [a.contact.id, 'US.2']);
    assert.equal((await store.resolveContact(tenantA, id({ bsuid: 'US.1' }), T)).contact.id, a.contact.id); // old id remains an alias
    const phoneOnly = await store.resolveContact(tenantA, id({ phone: '966512345678' }), T);
    const bsuidOnly = await store.resolveContact(tenantA, id({ bsuid: 'US.9' }), T);
    const both = await store.resolveContact(tenantA, id({ phone: '966512345678', bsuid: 'US.9' }), T);
    assert.deepEqual([both.conflict, both.contact.id], [true, phoneOnly.contact.id]); // oldest wins, never auto-merged
    assert.notEqual(phoneOnly.contact.id, bsuidOnly.contact.id);
    const other = await store.resolveContact(tenantB, id({ phone: '16505551234' }), T);
    assert.notEqual(other.contact.id, a.contact.id);
  });

  test(`[${name}] conversations: one per (connection, contact); the 24h anchor only moves forward and only for customer inbound`, async () => {
    const { store, tenantA, connectionA: c } = await make();
    const { contact } = await store.resolveContact(tenantA, id({ phone: '966512345678' }), T);
    const t1 = new Date(T.getTime() + 1000), t0 = new Date(T.getTime() - 1000);
    const echo = await store.upsertConversation(tenantA, c.id, contact.id, T, { customerInbound: false });
    assert.equal(echo.lastCustomerInboundAt, null);
    const in1 = await store.upsertConversation(tenantA, c.id, contact.id, t1, { customerInbound: true });
    assert.equal(in1.id, echo.id);
    const late = await store.upsertConversation(tenantA, c.id, contact.id, t0, { customerInbound: true });
    assert.equal(late.lastCustomerInboundAt?.getTime(), t1.getTime());
  });

  test(`[${name}] messages are idempotent by (connection, provider id); statuses never regress`, async () => {
    const { store, tenantA, connectionA: c } = await make();
    const { contact } = await store.resolveContact(tenantA, id({ phone: '966512345678' }), T);
    const conv = await store.upsertConversation(tenantA, c.id, contact.id, T, { customerInbound: true });
    const first = await store.insertMessage(msg(c, conv.id, contact.id, 'wamid.1'));
    const dup = await store.insertMessage(msg(c, conv.id, contact.id, 'wamid.1'));
    assert.deepEqual([first.duplicate, dup.duplicate, dup.id], [false, true, first.id]);
    assert.equal((await store.applyStatus(c.id, 'wamid.1', 'sent', T)).applied, true);
    assert.equal((await store.applyStatus(c.id, 'wamid.1', 'read', T)).applied, true);
    assert.equal((await store.applyStatus(c.id, 'wamid.1', 'delivered', T)).applied, false);
    assert.equal((await store.applyStatus(c.id, 'wamid.404', 'sent', T)).applied, false);
  });

  test(`[${name}] matches and actions are idempotent (crash-safe retries)`, async () => {
    const { store, tenantA, connectionA: c } = await make();
    const { contact } = await store.resolveContact(tenantA, id({ phone: '966512345678' }), T);
    const conv = await store.upsertConversation(tenantA, c.id, contact.id, T, { customerInbound: true });
    const m = await store.insertMessage(msg(c, conv.id, contact.id, 'wamid.2'));
    assert.equal(await store.getMatch('rule-x', m.id), null);
    const r1 = await store.recordMatch({ tenantId: tenantA, ruleId: 'rule-x', messageId: m.id, matchScore: 90, matchType: 'NORMALIZED', explanation: [] });
    const r2 = await store.recordMatch({ tenantId: tenantA, ruleId: 'rule-x', messageId: m.id, matchScore: 90, matchType: 'NORMALIZED', explanation: [] });
    assert.equal(r1.id, r2.id);
    assert.deepEqual(await store.getMatch('rule-x', m.id), { id: r1.id, actionsCompleted: false });
    const a = { idempotencyKey: `${r1.id}:0:ADD_TAG`, type: 'ADD_TAG' as const, mode: 'EXECUTE' as const, tenantId: tenantA, connectionId: c.id, conversationId: conv.id, contactId: contact.id, messageId: m.id, matchId: r1.id, tag: 'hot' };
    await store.executeAction(a);
    await store.executeAction(a); // must not throw or double-apply
    await store.completeMatch(r1.id);
    assert.deepEqual(await store.getMatch('rule-x', m.id), { id: r1.id, actionsCompleted: true });
    await store.setMarketingPreference(contact.id, 'OPTED_OUT');
    assert.equal((await store.resolveContact(tenantA, id({ phone: '966512345678' }), T)).contact.marketingOptIn, 'OPTED_OUT');
  });
}
