import type { GraphClient } from '../meta/graph-client.ts';
import type { TemplateInfo } from '../meta/templates.ts';
import type { TemplateLookup } from './service.ts';

export interface TemplateRepo {
  /** Upsert everything fetched and mark templates that disappeared from Meta as removed (so they can no longer be used). */
  replaceForConnection(connectionId: string, templates: readonly TemplateInfo[]): Promise<{ upserted: number; removed: number }>;
  find(connectionId: string, name: string, language: string): Promise<TemplateInfo | null>;
  list(connectionId: string): Promise<TemplateInfo[]>;
}

export async function syncTemplates(deps: { graph: Pick<GraphClient, 'listTemplates'>; repo: TemplateRepo }, i: { connectionId: string; wabaId: string; token: string }): Promise<{ fetched: number; upserted: number; removed: number }> {
  const templates = await deps.graph.listTemplates(i.wabaId, i.token);
  return { fetched: templates.length, ...(await deps.repo.replaceForConnection(i.connectionId, templates)) };
}

/** Only status APPROVED is sendable (PENDING/REJECTED/PAUSED/DISABLED are all refused by Meta). */
export const templateLookupFrom = (repo: TemplateRepo): TemplateLookup => async (connectionId, content) => {
  const t = await repo.find(connectionId, content.name, content.language);
  return t ? { approved: t.status === 'APPROVED', category: t.category, bodyParamCount: t.bodyParamCount } : null;
};

export class MemoryTemplateRepo implements TemplateRepo {
  rows = new Map<string, TemplateInfo[]>();
  async replaceForConnection(connectionId: string, templates: readonly TemplateInfo[]) {
    const before = this.rows.get(connectionId) ?? [];
    this.rows.set(connectionId, [...templates]);
    const keep = new Set(templates.map((t) => `${t.name}|${t.language}`));
    return { upserted: templates.length, removed: before.filter((t) => !keep.has(`${t.name}|${t.language}`)).length };
  }
  async find(connectionId: string, name: string, language: string) { return (this.rows.get(connectionId) ?? []).find((t) => t.name === name && t.language === language) ?? null; }
  async list(connectionId: string) { return [...(this.rows.get(connectionId) ?? [])]; }
}
