import type { TemplateInfo, TemplateRepo } from '@nabd/core';
import { withTenant, type Pool } from './pg.ts';

const map = (x: Record<string, any>): TemplateInfo => ({ name: x['name'], language: x['language'], status: x['status'], category: x['category'], metaId: x['meta_id'], bodyParamCount: x['body_param_count'] });

export class PgTemplateRepo implements TemplateRepo {
  readonly #pool: Pool;
  readonly #tenantId: string;
  constructor(pool: Pool, tenantId: string) { this.#pool = pool; this.#tenantId = tenantId; }

  /** One statement upserts everything fetched; templates that disappeared from Meta are marked removed (never deleted: history stays explainable). */
  async replaceForConnection(connectionId: string, templates: readonly TemplateInfo[]): Promise<{ upserted: number; removed: number }> {
    return withTenant(this.#pool, this.#tenantId, async (c) => {
      const col = <K extends keyof TemplateInfo>(k: K) => templates.map((t) => t[k]);
      if (templates.length > 0) {
        await c.query(
          `INSERT INTO message_templates (tenant_id, connection_id, name, language, status, category, meta_id, body_param_count)
           SELECT $1, $2, t.name, t.language, t.status, t.category, t.meta_id, t.n
           FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::int[]) AS t(name, language, status, category, meta_id, n)
           ON CONFLICT (connection_id, name, language) DO UPDATE SET status = EXCLUDED.status, category = EXCLUDED.category, meta_id = EXCLUDED.meta_id,
             body_param_count = EXCLUDED.body_param_count, removed_at = NULL, synced_at = now()`,
          [this.#tenantId, connectionId, col('name'), col('language'), col('status'), col('category'), col('metaId'), col('bodyParamCount')]);
      }
      const gone = await c.query(
        `UPDATE message_templates m SET removed_at = now()
         WHERE m.connection_id = $1 AND m.removed_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM unnest($2::text[], $3::text[]) AS t(name, language) WHERE t.name = m.name AND t.language = m.language)`,
        [connectionId, col('name'), col('language')]);
      return { upserted: templates.length, removed: gone.rowCount ?? 0 };
    });
  }

  async find(connectionId: string, name: string, language: string): Promise<TemplateInfo | null> {
    const r = (await withTenant(this.#pool, this.#tenantId, (c) => c.query('SELECT * FROM message_templates WHERE connection_id = $1 AND name = $2 AND language = $3 AND removed_at IS NULL', [connectionId, name, language]))).rows[0];
    return r ? map(r) : null;
  }

  async list(connectionId: string): Promise<TemplateInfo[]> {
    return (await withTenant(this.#pool, this.#tenantId, (c) => c.query('SELECT * FROM message_templates WHERE connection_id = $1 AND removed_at IS NULL ORDER BY name, language', [connectionId]))).rows.map(map);
  }
}
