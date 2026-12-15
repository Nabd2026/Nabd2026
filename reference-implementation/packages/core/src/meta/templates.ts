import { asArr, asRec, asStr } from '../util/guards.ts';

export type TemplateCategory = 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';
export type TemplateInfo = { name: string; language: string; status: string; category: TemplateCategory | null; metaId: string | null; bodyParamCount: number };

const nn = <T>(x: T | null): x is T => x !== null;

/** Highest `{{n}}` placeholder of the BODY component = how many body parameters a send MUST provide (a mismatch is rejected by Meta). */
function bodyParams(components: unknown): number {
  const body = asArr(components).map(asRec).filter(nn).find((c) => asStr(c['type'])?.toUpperCase() === 'BODY');
  const text = asStr(body?.['text']) ?? '';
  return Math.max(0, ...[...text.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])));
}

/** Parses one page of `GET /{waba_id}/message_templates`. `after` is returned only when another page exists. */
export function parseTemplateList(json: unknown): { templates: TemplateInfo[]; after: string | null } {
  const r = asRec(json);
  const templates = asArr(r?.['data']).map(asRec).filter(nn).flatMap((t): TemplateInfo[] => {
    const name = asStr(t['name']); const language = asStr(t['language']); const status = asStr(t['status']);
    if (!name || !language || !status) return [];
    const cat = asStr(t['category'])?.toUpperCase();
    return [{ name, language, status: status.toUpperCase(), category: cat === 'MARKETING' || cat === 'UTILITY' || cat === 'AUTHENTICATION' ? cat : null, metaId: asStr(t['id']), bodyParamCount: bodyParams(t['components']) }];
  });
  const paging = asRec(r?.['paging']);
  return { templates, after: paging?.['next'] ? asStr(asRec(paging['cursors'])?.['after']) : null };
}
