import { asRec, asStr, type Rec } from '../util/guards.ts';

/**
 * WhatsApp usernames (2026) mean a phone number may be ABSENT. The stable identifier is the
 * Business-Scoped User ID (BSUID, e.g. `US.13491208655302741918`). Never assume `wa_id` is a phone.
 */
export type ContactIdentity = {
  phone: string | null; // digits only (E.164 without '+')
  bsuid: string | null;
  parentBsuid: string | null;
  username: string | null;
  displayName: string | null;
};

const BSUID_RE = /^[A-Z]{2}\.[A-Za-z0-9]{1,128}$/;

export function looksLikeBsuid(v: unknown): v is string {
  return typeof v === 'string' && BSUID_RE.test(v);
}

export function normalizePhone(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const digits = v.replace(/[\s()+\-.]/g, '');
  return /^\d{6,15}$/.test(digits) ? digits : null;
}

export function emptyIdentity(): ContactIdentity {
  return { phone: null, bsuid: null, parentBsuid: null, username: null, displayName: null };
}

export function hasAnyIdentity(i: ContactIdentity): boolean {
  return i.phone !== null || i.bsuid !== null;
}

/** Builds an identity from the loosely-typed pieces of a webhook (from/to/recipient + contacts[] entry). */
export function buildIdentity(p: { id?: unknown; userId?: unknown; parentUserId?: unknown; contact?: Rec | null }): ContactIdentity {
  const c = p.contact ?? null;
  const profile = c ? asRec(c['profile']) : null;
  const id = asStr(p.id);
  const waId = c ? asStr(c['wa_id']) : null;

  const bsuid = [p.userId, c?.['user_id'], id, waId].find(looksLikeBsuid) ?? null;
  const parentBsuid = [p.parentUserId, c?.['parent_user_id']].find(looksLikeBsuid) ?? null;
  return {
    phone: normalizePhone(id) ?? normalizePhone(waId),
    bsuid,
    parentBsuid,
    username: asStr(profile?.['username']) ?? (c ? asStr(c['username']) : null),
    displayName: asStr(profile?.['name']),
  };
}

/** Lookup keys, strongest first. A contact may be found through ANY key and then enriched with the others. */
export function identityKeys(i: ContactIdentity): string[] {
  const keys: string[] = [];
  if (i.bsuid) keys.push(`bsuid:${i.bsuid}`);
  if (i.phone) keys.push(`phone:${i.phone}`);
  return keys;
}

export function maskPhone(phone: string | null): string {
  if (!phone) return '—';
  if (phone.length <= 6) return '•'.repeat(phone.length);
  return `${phone.slice(0, 3)}${'•'.repeat(phone.length - 6)}${phone.slice(-3)}`;
}

export function maskIdentity(i: ContactIdentity): string {
  if (i.phone) return maskPhone(i.phone);
  if (i.bsuid) return `${i.bsuid.slice(0, 4)}•••${i.bsuid.slice(-3)}`;
  return '—';
}
