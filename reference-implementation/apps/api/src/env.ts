import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  PUBLIC_BASE_URL: z.url(),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  META_APP_ID: z.string().min(1),
  META_APP_SECRET: z.string().min(1),
  /** Set ONLY while rotating the App Secret (both secrets are accepted for the overlap), then remove. */
  META_APP_SECRET_PREVIOUS: z.string().min(1).optional(),
  META_WEBHOOK_VERIFY_TOKEN: z.string().min(16),
  META_EMBEDDED_SIGNUP_CONFIG_ID: z.string().min(1),
  META_GRAPH_API_VERSION: z.string().regex(/^v\d{2}\.\d$/).default('v26.0'),
  META_ES_VERSION: z.literal('v5').default('v5'),
  ENCRYPTION_KEYS: z.string().min(1),
  ENCRYPTION_KEY_CURRENT: z.string().min(1),
}).superRefine((value, ctx) => {
  if (value.NODE_ENV === 'production' && new URL(value.PUBLIC_BASE_URL).protocol !== 'https:') {
    ctx.addIssue({ code: 'custom', path: ['PUBLIC_BASE_URL'], message: 'HTTPS is required in production' });
  }
});
export type Env = z.infer<typeof schema>;

/** Fails fast at boot. Only variable NAMES are printed, never values. */
export function loadEnv(src: Record<string, string | undefined> = process.env): Env {
  const r = schema.safeParse(src);
  if (!r.success) {
    const names = [...new Set(r.error.issues.map((i) => String(i.path[0])))];
    throw new Error(`Invalid or missing environment variables: ${names.join(', ')}`);
  }
  return r.data;
}
