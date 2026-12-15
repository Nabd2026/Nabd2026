import { normalizeText } from '../text/arabic.ts';
import { asRec, type Rec } from '../util/guards.ts';

export const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export type Priority = (typeof PRIORITIES)[number];
const RANK: Record<Priority, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };
const isPriority = (v: unknown): v is Priority => typeof v === 'string' && (PRIORITIES as readonly string[]).includes(v);

type FieldKind = 'string' | 'number' | 'boolean' | 'text' | 'stringArray' | 'priority';
/** WHITELIST of addressable fields. Users never write paths, JS, SQL or regex: only these names. */
export const FIELDS = {
  'message.intent': 'string', 'message.category': 'string', 'message.type': 'string', 'message.direction': 'string',
  'message.matchScore': 'number', 'message.modelConfidence': 'number', 'message.priority': 'priority',
  'message.text': 'text', 'message.isHistorical': 'boolean',
  'contact.isBlocked': 'boolean', 'contact.optedOut': 'boolean', 'contact.tags': 'stringArray',
  'connection.id': 'string', 'conversation.id': 'string', 'radar.id': 'string', 'rule.id': 'string',
  'time.hour': 'number', 'time.weekday': 'number',
} as const satisfies Record<string, FieldKind>;
export type FieldName = keyof typeof FIELDS;

const OPS: Record<FieldKind, readonly string[]> = {
  string: ['eq', 'ne', 'in', 'nin', 'startsWith', 'contains', 'exists'],
  number: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'between', 'exists'],
  boolean: ['eq', 'ne'],
  text: ['contains', 'containsAny', 'notContains'],
  stringArray: ['contains', 'containsAny', 'exists'],
  priority: ['eq', 'ne', 'in', 'gte', 'lte'],
};

export type Scalar = string | number | boolean;
export type Leaf = { field: FieldName; op: string; value?: Scalar | Scalar[] };
export type Condition = { all: Condition[] } | { any: Condition[] } | { not: Condition } | Leaf;

export const ACTION_TYPES = [
  'CREATE_LIVE_CARD', 'SAVE_RESULT', 'ADD_TAG', 'ASSIGN_CONVERSATION', 'CREATE_ALERT',
  'SEND_EMAIL', 'CREATE_DRAFT_REPLY', 'NOTIFY_WEBHOOK', 'SEND_WHATSAPP_MESSAGE',
] as const;
export type ActionType = (typeof ACTION_TYPES)[number];
export type ActionDef = { type: ActionType; priority?: Priority; tag?: string; userId?: string; templateId?: string; endpointId?: string };
export type RuleDefinition = { all?: Condition[]; any?: Condition[]; actions: ActionDef[] };

export const LIMITS = { maxDepth: 4, maxNodes: 40, maxString: 200, maxArray: 50, maxActions: 10 } as const;
export type ValidationResult = { ok: true; rule: RuleDefinition } | { ok: false; errors: string[] };

const ACTION_PARAMS: Record<ActionType, { required: readonly (keyof ActionDef)[]; optional: readonly (keyof ActionDef)[] }> = {
  CREATE_LIVE_CARD: { required: [], optional: [] },
  SAVE_RESULT: { required: [], optional: [] },
  ADD_TAG: { required: ['tag'], optional: [] },
  ASSIGN_CONVERSATION: { required: ['userId'], optional: [] },
  CREATE_ALERT: { required: ['priority'], optional: [] },
  SEND_EMAIL: { required: ['templateId'], optional: [] },
  CREATE_DRAFT_REPLY: { required: ['templateId'], optional: [] },
  NOTIFY_WEBHOOK: { required: ['endpointId'], optional: [] },
  SEND_WHATSAPP_MESSAGE: { required: ['templateId'], optional: [] },
};
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TAG_RE = /^[\p{L}\p{N}_\- ]{1,40}$/u;

type State = { nodes: number; errors: string[] };

function checkScalar(kind: FieldKind, v: unknown): v is Scalar {
  if (kind === 'number') return typeof v === 'number' && Number.isFinite(v);
  if (kind === 'boolean') return typeof v === 'boolean';
  if (kind === 'priority') return isPriority(v);
  return typeof v === 'string' && v.length <= LIMITS.maxString;
}

function validateLeaf(n: Rec, path: string, st: State): void {
  const keys = Object.keys(n);
  if (keys.some((k) => !['field', 'op', 'value'].includes(k))) st.errors.push(`${path}: unknown keys (${keys.join(',')})`);
  const field = n['field'];
  if (typeof field !== 'string' || !Object.hasOwn(FIELDS, field)) { st.errors.push(`${path}: unknown field`); return; }
  const kind = FIELDS[field as FieldName];
  const op = n['op'];
  if (typeof op !== 'string' || !OPS[kind].includes(op)) { st.errors.push(`${path}: op '${String(op)}' not allowed for ${field} (${kind})`); return; }
  const v = n['value'];
  if (op === 'exists') { if (v !== undefined) st.errors.push(`${path}: 'exists' takes no value`); return; }
  const elemKind: FieldKind = kind === 'stringArray' || kind === 'text' ? 'string' : kind;
  if (op === 'in' || op === 'nin' || op === 'containsAny') {
    if (!Array.isArray(v) || v.length === 0 || v.length > LIMITS.maxArray || !v.every((x) => checkScalar(elemKind, x))) st.errors.push(`${path}: '${op}' needs a non-empty array of valid values`);
  } else if (op === 'between') {
    if (!Array.isArray(v) || v.length !== 2 || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) st.errors.push(`${path}: 'between' needs [min,max]`);
  } else if (!checkScalar(elemKind, v)) st.errors.push(`${path}: invalid value for ${field} ${op}`);
}

function validateNode(n: unknown, depth: number, path: string, st: State): void {
  if (++st.nodes > LIMITS.maxNodes) { if (st.nodes === LIMITS.maxNodes + 1) st.errors.push(`too many nodes (max ${LIMITS.maxNodes})`); return; }
  if (depth > LIMITS.maxDepth) { st.errors.push(`${path}: too deep (max ${LIMITS.maxDepth})`); return; }
  const r = asRec(n);
  if (!r) { st.errors.push(`${path}: not an object`); return; }
  const group = (['all', 'any', 'not'] as const).filter((k) => k in r);
  if (group.length > 1 || (group.length === 1 && Object.keys(r).length !== 1)) { st.errors.push(`${path}: a group node has exactly one key`); return; }
  if (group[0] === 'not') return validateNode(r['not'], depth + 1, `${path}.not`, st);
  if (group[0]) {
    const list = r[group[0]];
    if (!Array.isArray(list) || list.length === 0) { st.errors.push(`${path}.${group[0]}: needs a non-empty array`); return; }
    list.forEach((c, i) => validateNode(c, depth + 1, `${path}.${group[0]}[${i}]`, st));
    return;
  }
  validateLeaf(r, path, st);
}

function validateAction(a: unknown, i: number, st: State): ActionDef | null {
  const r = asRec(a);
  const path = `actions[${i}]`;
  if (!r || typeof r['type'] !== 'string' || !(ACTION_TYPES as readonly string[]).includes(r['type'])) { st.errors.push(`${path}: unknown action type`); return null; }
  const type = r['type'] as ActionType;
  const spec = ACTION_PARAMS[type];
  const extra = Object.keys(r).filter((k) => k !== 'type' && !spec.required.includes(k as keyof ActionDef) && !spec.optional.includes(k as keyof ActionDef));
  if (extra.length) st.errors.push(`${path}: unexpected params (${extra.join(',')})`);
  for (const req of spec.required) if (r[req] === undefined) st.errors.push(`${path}: missing '${req}'`);
  if (r['priority'] !== undefined && !isPriority(r['priority'])) st.errors.push(`${path}: bad priority`);
  if (r['tag'] !== undefined && !(typeof r['tag'] === 'string' && TAG_RE.test(r['tag']))) st.errors.push(`${path}: bad tag`);
  for (const k of ['userId', 'templateId', 'endpointId'] as const) if (r[k] !== undefined && !(typeof r[k] === 'string' && ID_RE.test(r[k]))) st.errors.push(`${path}: bad ${k}`);
  return r as unknown as ActionDef;
}

export function validateRuleDefinition(input: unknown): ValidationResult {
  const st: State = { nodes: 0, errors: [] };
  const r = asRec(input);
  if (!r) return { ok: false, errors: ['rule must be an object'] };
  const extra = Object.keys(r).filter((k) => !['all', 'any', 'actions'].includes(k));
  if (extra.length) st.errors.push(`unknown top-level keys (${extra.join(',')})`);
  const hasAll = Array.isArray(r['all']) && r['all'].length > 0;
  const hasAny = Array.isArray(r['any']) && r['any'].length > 0;
  if (!hasAll && !hasAny) st.errors.push('rule needs at least one condition in all/any');
  if (r['all'] !== undefined) validateNode({ all: r['all'] }, 1, '$', st);
  if (r['any'] !== undefined) validateNode({ any: r['any'] }, 1, '$', st);
  const actions = Array.isArray(r['actions']) ? r['actions'] : [];
  if (actions.length === 0 || actions.length > LIMITS.maxActions) st.errors.push(`actions: 1..${LIMITS.maxActions} required`);
  const parsed = actions.map((a, i) => validateAction(a, i, st));
  if (st.errors.length) return { ok: false, errors: st.errors };
  return { ok: true, rule: { ...(hasAll ? { all: r['all'] as Condition[] } : {}), ...(hasAny ? { any: r['any'] as Condition[] } : {}), actions: parsed as ActionDef[] } };
}

export type RuleContext = Record<string, unknown>;
export type TraceEntry = { path: string; field?: string; op?: string; actual?: string | number | boolean | null; result: boolean };

function resolve(ctx: RuleContext, field: FieldName): unknown {
  const [ns, key] = field.split('.') as [string, string];
  const o = Object.hasOwn(ctx, ns) ? asRec(ctx[ns]) : null; // own props only: no prototype lookups
  return o && Object.hasOwn(o, key) ? o[key] : undefined;
}

function evalLeaf(leaf: Leaf, ctx: RuleContext, path: string, trace: TraceEntry[]): boolean {
  const kind = FIELDS[leaf.field];
  const left = resolve(ctx, leaf.field);
  const v = leaf.value;
  const has = left !== undefined && left !== null;
  let res = false;
  switch (leaf.op) {
    case 'exists': res = has && !(Array.isArray(left) && left.length === 0); break;
    case 'eq': res = has && (kind === 'text' ? false : left === v); break;
    case 'ne': res = !has || left !== v; break;
    case 'gt': res = typeof left === 'number' && typeof v === 'number' && left > v; break;
    case 'gte': res = kind === 'priority' ? has && isPriority(left) && isPriority(v) && RANK[left] >= RANK[v] : typeof left === 'number' && typeof v === 'number' && left >= v; break;
    case 'lt': res = typeof left === 'number' && typeof v === 'number' && left < v; break;
    case 'lte': res = kind === 'priority' ? has && isPriority(left) && isPriority(v) && RANK[left] <= RANK[v] : typeof left === 'number' && typeof v === 'number' && left <= v; break;
    case 'between': res = typeof left === 'number' && Array.isArray(v) && left >= Number(v[0]) && left <= Number(v[1]); break;
    case 'in': res = has && Array.isArray(v) && v.includes(left as Scalar); break;
    case 'nin': res = !has || !(Array.isArray(v) && v.includes(left as Scalar)); break;
    case 'startsWith': res = typeof left === 'string' && typeof v === 'string' && left.toLowerCase().startsWith(v.toLowerCase()); break;
    case 'contains':
      if (kind === 'stringArray') res = Array.isArray(left) && left.includes(v);
      else if (kind === 'text') res = typeof left === 'string' && typeof v === 'string' && normalizeText(left).includes(normalizeText(v));
      else res = typeof left === 'string' && typeof v === 'string' && left.toLowerCase().includes(v.toLowerCase());
      break;
    case 'containsAny':
      if (kind === 'stringArray') res = Array.isArray(left) && Array.isArray(v) && v.some((x) => left.includes(x));
      else res = typeof left === 'string' && Array.isArray(v) && v.some((x) => typeof x === 'string' && normalizeText(left).includes(normalizeText(x)));
      break;
    case 'notContains': res = !(typeof left === 'string' && typeof v === 'string' && normalizeText(left).includes(normalizeText(v))); break;
    default: res = false;
  }
  // Never copy message text into traces (privacy): record only scalars of non-text fields.
  const actual = kind === 'text' || kind === 'stringArray' ? undefined : (typeof left === 'string' || typeof left === 'number' || typeof left === 'boolean' ? left : null);
  trace.push({ path, field: leaf.field, op: leaf.op, ...(actual !== undefined ? { actual } : {}), result: res });
  return res;
}

function evalNode(n: Condition, ctx: RuleContext, path: string, trace: TraceEntry[]): boolean {
  if ('all' in n) return n.all.every((c, i) => evalNode(c, ctx, `${path}.all[${i}]`, trace));
  if ('any' in n) return n.any.some((c, i) => evalNode(c, ctx, `${path}.any[${i}]`, trace));
  if ('not' in n) return !evalNode(n.not, ctx, `${path}.not`, trace);
  return evalLeaf(n, ctx, path, trace);
}

/** Evaluate an ALREADY VALIDATED rule. `all` AND `any` must both hold when both are present. */
export function evaluateRule(rule: RuleDefinition, ctx: RuleContext): { matched: boolean; trace: TraceEntry[] } {
  const trace: TraceEntry[] = [];
  const a = rule.all ? rule.all.every((c, i) => evalNode(c, ctx, `$.all[${i}]`, trace)) : true;
  const b = rule.any ? rule.any.some((c, i) => evalNode(c, ctx, `$.any[${i}]`, trace)) : true;
  return { matched: a && b, trace };
}

/** Local hour (0-23) and weekday (0=Sunday) in an IANA time zone, e.g. 'Asia/Riyadh'. */
export function localTimeParts(date: Date, timeZone: string): { hour: number; weekday: number } {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23', weekday: 'short' }).formatToParts(date);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const wd = parts.find((p) => p.type === 'weekday')?.value ?? 'Sun';
  return { hour, weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(wd) };
}

/** The canonical rule from the product spec: alert on strong, non-blocked matches. */
export function standardAlertRule(minScore: number, priority: Priority): RuleDefinition {
  return {
    all: [
      { field: 'message.matchScore', op: 'gte', value: minScore },
      { field: 'contact.isBlocked', op: 'eq', value: false },
    ],
    actions: [{ type: 'CREATE_LIVE_CARD' }, { type: 'SAVE_RESULT' }, { type: 'CREATE_ALERT', priority }],
  };
}
