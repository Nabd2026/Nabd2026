import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRule, localTimeParts, standardAlertRule, validateRuleDefinition } from '../src/engine/rules.ts';

const ok = (r: unknown) => { const v = validateRuleDefinition(r); assert.equal(v.ok, true, JSON.stringify(v)); return (v as { ok: true; rule: Parameters<typeof evaluateRule>[0] }).rule; };
const bad = (r: unknown) => { const v = validateRuleDefinition(r); assert.equal(v.ok, false); return (v as { ok: false; errors: string[] }).errors.join(' | '); };

test('the canonical rule from the spec validates and evaluates', () => {
  const rule = ok({
    all: [
      { field: 'message.intent', op: 'eq', value: 'LAPTOP_MAINTENANCE' },
      { field: 'message.matchScore', op: 'gte', value: 80 },
      { field: 'contact.isBlocked', op: 'eq', value: false },
    ],
    actions: [{ type: 'CREATE_LIVE_CARD' }, { type: 'SAVE_RESULT' }, { type: 'CREATE_ALERT', priority: 'HIGH' }],
  });
  const ctx = { message: { intent: 'LAPTOP_MAINTENANCE', matchScore: 91 }, contact: { isBlocked: false } };
  assert.equal(evaluateRule(rule, ctx).matched, true);
  assert.equal(evaluateRule(rule, { ...ctx, contact: { isBlocked: true } }).matched, false);
  assert.equal(evaluateRule(rule, { ...ctx, message: { intent: 'LAPTOP_MAINTENANCE', matchScore: 79 } }).matched, false);
});

test('AND / OR / NOT nesting, priority ordering, between, text with Arabic normalization, tags', () => {
  const rule = ok({
    all: [{ any: [{ field: 'message.priority', op: 'gte', value: 'HIGH' }, { field: 'message.matchScore', op: 'between', value: [90, 100] }] }, { not: { field: 'message.text', op: 'contains', value: 'اعلان' } }],
    any: [{ field: 'contact.tags', op: 'containsAny', value: ['vip', 'قديم'] }, { field: 'time.hour', op: 'between', value: [8, 17] }],
    actions: [{ type: 'ADD_TAG', tag: 'hot lead' }],
  });
  const base = { message: { priority: 'MEDIUM', matchScore: 95, text: 'أحتاج صيانة' }, contact: { tags: ['vip'] }, time: { hour: 22 } };
  assert.equal(evaluateRule(rule, base).matched, true);
  assert.equal(evaluateRule(rule, { ...base, contact: { tags: [] } }).matched, false);               // any-group fails, hour 22 outside
  assert.equal(evaluateRule(rule, { ...base, contact: { tags: [] }, time: { hour: 10 } }).matched, true);
  assert.equal(evaluateRule(rule, { ...base, message: { ...base.message, text: 'إِعْلان: صيانة' } }).matched, false); // normalized contains
  assert.equal(evaluateRule(rule, { ...base, message: { priority: 'LOW', matchScore: 50, text: 'x' } }).matched, false);
});

test('missing values: eq/gt are false, ne/nin/notContains are true, exists is false', () => {
  const r = ok({ all: [{ field: 'message.intent', op: 'ne', value: 'X' }, { field: 'message.category', op: 'nin', value: ['A'] }, { field: 'message.text', op: 'notContains', value: 'z' }], actions: [{ type: 'SAVE_RESULT' }] });
  assert.equal(evaluateRule(r, {}).matched, true);
  const r2 = ok({ all: [{ field: 'message.matchScore', op: 'gt', value: 1 }], actions: [{ type: 'SAVE_RESULT' }] });
  assert.equal(evaluateRule(r2, {}).matched, false);
  const r3 = ok({ all: [{ field: 'message.intent', op: 'exists' }], actions: [{ type: 'SAVE_RESULT' }] });
  assert.equal(evaluateRule(r3, { message: {} }).matched, false);
  assert.equal(evaluateRule(r3, { message: { intent: 'A' } }).matched, true);
});

test('validation rejects unknown fields/ops/actions/keys and bad values', () => {
  assert.match(bad({ all: [{ field: 'message.__proto__', op: 'eq', value: 1 }], actions: [{ type: 'SAVE_RESULT' }] }), /unknown field/);
  assert.match(bad({ all: [{ field: 'constructor.prototype', op: 'eq', value: 1 }], actions: [{ type: 'SAVE_RESULT' }] }), /unknown field/);
  assert.match(bad({ all: [{ field: 'message.matchScore', op: 'contains', value: 1 }], actions: [{ type: 'SAVE_RESULT' }] }), /not allowed/);
  assert.match(bad({ all: [{ field: 'message.matchScore', op: 'gte', value: '80' }], actions: [{ type: 'SAVE_RESULT' }] }), /invalid value/);
  assert.match(bad({ all: [{ field: 'message.priority', op: 'eq', value: 'URGENT' }], actions: [{ type: 'SAVE_RESULT' }] }), /invalid value/);
  assert.match(bad({ all: [{ field: 'message.matchScore', op: 'between', value: [1] }], actions: [{ type: 'SAVE_RESULT' }] }), /between/);
  assert.match(bad({ all: [{ field: 'message.intent', op: 'eq', value: 'x', extra: 1 }], actions: [{ type: 'SAVE_RESULT' }] }), /unknown keys/);
  assert.match(bad({ all: [{ field: 'message.intent', op: 'eq', value: 'x' }], actions: [{ type: 'RUN_SHELL' }] }), /unknown action/);
  assert.match(bad({ all: [{ field: 'message.intent', op: 'eq', value: 'x' }], actions: [{ type: 'ADD_TAG' }] }), /missing 'tag'/);
  assert.match(bad({ all: [{ field: 'message.intent', op: 'eq', value: 'x' }], actions: [{ type: 'CREATE_LIVE_CARD', evil: 1 }] }), /unexpected params/);
  assert.match(bad({ all: [{ field: 'message.intent', op: 'eq', value: 'x' }], actions: [{ type: 'NOTIFY_WEBHOOK', endpointId: 'https://evil' }] }), /bad endpointId/);
  assert.match(bad({ actions: [{ type: 'SAVE_RESULT' }] }), /at least one condition/);
  assert.match(bad({ all: [{ field: 'message.intent', op: 'eq', value: 'x' }], actions: [] }), /actions/);
  assert.match(bad({ all: [{ field: 'message.intent', op: 'eq', value: 'x' }], actions: [{ type: 'SAVE_RESULT' }], eval: 'process.exit()' }), /unknown top-level/);
  assert.match(bad('rm -rf /'), /must be an object/);
});

test('depth and size limits', () => {
  let deep: unknown = { field: 'message.intent', op: 'eq', value: 'x' };
  for (let i = 0; i < 6; i++) deep = { not: deep };
  assert.match(bad({ all: [deep], actions: [{ type: 'SAVE_RESULT' }] }), /too deep/);
  const many = Array.from({ length: 45 }, () => ({ field: 'message.intent', op: 'eq', value: 'x' }));
  assert.match(bad({ any: many, actions: [{ type: 'SAVE_RESULT' }] }), /too many nodes/);
});

test('prototype pollution cannot leak into evaluation (own properties only) and traces never hold message text', () => {
  const rule = ok({ all: [{ field: 'message.intent', op: 'eq', value: 'POLLUTED' }, { field: 'message.text', op: 'contains', value: 'سري' }], actions: [{ type: 'SAVE_RESULT' }] });
  const polluted = Object.create({ message: { intent: 'POLLUTED' } }) as Record<string, unknown>;
  assert.equal(evaluateRule(rule, polluted).matched, false);
  const { trace } = evaluateRule(rule, { message: { intent: 'POLLUTED', text: 'كلمة سري للغاية' } });
  assert.equal(JSON.stringify(trace).includes('سري'), false);
  assert.ok(trace.every((t) => t.field !== 'message.text' || t.actual === undefined));
});

test('time helpers and the standard alert rule', () => {
  const d = new Date('2026-11-23T19:30:00Z'); // Monday 22:30 in Riyadh (UTC+3)
  assert.deepEqual(localTimeParts(d, 'Asia/Riyadh'), { hour: 22, weekday: 1 });
  assert.deepEqual(localTimeParts(d, 'UTC'), { hour: 19, weekday: 1 });
  ok(standardAlertRule(80, 'HIGH'));
});
