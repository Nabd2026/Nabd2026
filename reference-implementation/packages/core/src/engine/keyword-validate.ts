import { clean, exactKeys, signals, strList, type Validated } from '../ai/schemas.ts';
import { asRec } from '../util/guards.ts';
import { MATCH_MODES, type KeywordRule, type MatchMode } from './keyword.ts';

const KEYS = ['intent', 'keywords', 'synonyms', 'excludedPhrases', 'positiveSignals', 'negativeSignals', 'contextMode', 'requireBefore', 'requireAfter', 'threshold', 'modes'] as const;

/** Strict validation of a USER-authored keyword rule (same limits as AI drafts). The id is assigned by the server, never by the client. */
export function validateKeywordRule(input: unknown, id: string): Validated<KeywordRule> {
  const errors: string[] = [];
  const r = asRec(input);
  if (!r) return { ok: false, errors: ['rule must be an object'] };
  exactKeys(r, KEYS, errors);
  const keywords = strList(r['keywords'], 'keywords', 30, 80, errors);
  if (keywords.length === 0) errors.push('keywords: at least one required');
  const synonyms = r['synonyms'] === undefined ? [] : strList(r['synonyms'], 'synonyms', 30, 80, errors);
  const excludedPhrases = r['excludedPhrases'] === undefined ? [] : strList(r['excludedPhrases'], 'excludedPhrases', 30, 80, errors);
  const requireBefore = r['requireBefore'] === undefined ? [] : strList(r['requireBefore'], 'requireBefore', 20, 80, errors);
  const requireAfter = r['requireAfter'] === undefined ? [] : strList(r['requireAfter'], 'requireAfter', 20, 80, errors);
  const positiveSignals = r['positiveSignals'] === undefined ? [] : signals(r['positiveSignals'], 'positiveSignals', errors);
  const negativeSignals = r['negativeSignals'] === undefined ? [] : signals(r['negativeSignals'], 'negativeSignals', errors);
  const contextMode = r['contextMode'] ?? 'NONE';
  if (typeof contextMode !== 'string' || !['NONE', 'BEFORE', 'AFTER', 'BOTH'].includes(contextMode)) errors.push('contextMode invalid');
  const threshold = r['threshold'] ?? 60;
  if (typeof threshold !== 'number' || !Number.isInteger(threshold) || threshold < 40 || threshold > 100) errors.push('threshold must be an integer 40..100');
  const intent = r['intent'];
  if (intent !== undefined && !(typeof intent === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(intent))) errors.push('intent must be UPPER_SNAKE_CASE');
  const modes = r['modes'];
  if (modes !== undefined && !(Array.isArray(modes) && modes.length > 0 && modes.every((m) => typeof m === 'string' && (MATCH_MODES as readonly string[]).includes(m)))) errors.push('modes invalid');
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      id, ...(typeof intent === 'string' ? { intent: clean(intent, 64) } : {}), keywords, synonyms, excludedPhrases, positiveSignals, negativeSignals,
      contextMode: contextMode as KeywordRule['contextMode'] & string, requireBefore, requireAfter, threshold: threshold as number, ...(modes ? { modes: modes as MatchMode[] } : {}),
    },
  };
}
