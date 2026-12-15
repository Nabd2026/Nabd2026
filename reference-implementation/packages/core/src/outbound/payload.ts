import type { Validated } from '../ai/schemas.ts';
import type { ContactIdentity } from '../meta/identity.ts';
import { asRec } from '../util/guards.ts';
import { sha256Hex, stableStringify } from '../util/hash.ts';

export type OutboundContent = { kind: 'FREE_FORM'; text: string } | { kind: 'TEMPLATE'; name: string; language: string; bodyParams: string[] };

/** The approval binds to THIS hash: any change to the content (text, template, params) invalidates it. */
export const contentSha256 = (c: OutboundContent): string => sha256Hex(stableStringify(c));

export function validateOutboundContent(input: unknown): Validated<OutboundContent> {
  const r = asRec(input);
  if (!r) return { ok: false, errors: ['content must be an object'] };
  const extra = (allowed: string[]) => Object.keys(r).filter((k) => !allowed.includes(k));
  if (r['kind'] === 'FREE_FORM') {
    const text = r['text'];
    if (extra(['kind', 'text']).length) return { ok: false, errors: ['unexpected keys'] };
    if (typeof text !== 'string' || text.trim().length === 0 || text.length > 4096) return { ok: false, errors: ['text must be 1..4096 characters'] };
    return { ok: true, value: { kind: 'FREE_FORM', text } };
  }
  if (r['kind'] === 'TEMPLATE') {
    const { name, language } = r;
    const params = r['bodyParams'] ?? [];
    if (extra(['kind', 'name', 'language', 'bodyParams']).length) return { ok: false, errors: ['unexpected keys'] };
    if (typeof name !== 'string' || !/^[a-z0-9_]{1,512}$/.test(name)) return { ok: false, errors: ['template name must match [a-z0-9_]{1,512}'] };
    if (typeof language !== 'string' || !/^[a-z]{2,3}(_[A-Z]{2})?$/.test(language)) return { ok: false, errors: ['language must look like ar or en_US'] };
    if (!Array.isArray(params) || params.length > 20 || !params.every((p) => typeof p === 'string' && p.length <= 1024)) return { ok: false, errors: ['bodyParams: ≤20 strings of ≤1024 characters'] };
    return { ok: true, value: { kind: 'TEMPLATE', name, language, bodyParams: params as string[] } };
  }
  return { ok: false, errors: ['kind must be FREE_FORM or TEMPLATE'] };
}

/**
 * Cloud API `POST /{phone_number_id}/messages` body. Phone → `to`; BSUID → `recipient`.
 * ASSUMPTION to re-verify before enabling `preferBsuid`: Meta's BSUID docs address username users through `recipient`.
 */
export function buildCloudApiPayload(identity: ContactIdentity, content: OutboundContent, addressing: 'BSUID' | 'PHONE'): Record<string, unknown> {
  const base: Record<string, unknown> = { messaging_product: 'whatsapp', recipient_type: 'individual' };
  if (addressing === 'BSUID') { if (!identity.bsuid) throw new Error('NO_BSUID'); base['recipient'] = identity.bsuid; }
  else { if (!identity.phone) throw new Error('NO_PHONE'); base['to'] = identity.phone; }
  if (content.kind === 'FREE_FORM') return { ...base, type: 'text', text: { body: content.text, preview_url: false } };
  return {
    ...base, type: 'template',
    template: { name: content.name, language: { code: content.language }, ...(content.bodyParams.length ? { components: [{ type: 'body', parameters: content.bodyParams.map((t) => ({ type: 'text', text: t })) }] } : {}) },
  };
}
