export type NormalizeOptions = {
  stripDiacritics?: boolean; stripTatweel?: boolean; unifyAlef?: boolean; unifyYa?: boolean; unifyTaMarbuta?: boolean;
  unifyHamza?: boolean; collapseRepeats?: boolean; digitsToAscii?: boolean; lowercase?: boolean; stripPunctuation?: boolean;
};

/** Conservative defaults: never changes word meaning. `unifyTaMarbuta` / `unifyHamza` are aggressive and OFF by default. */
export const DEFAULT_NORMALIZE: Required<NormalizeOptions> = {
  stripDiacritics: true, stripTatweel: true, unifyAlef: true, unifyYa: true, unifyTaMarbuta: false,
  unifyHamza: false, collapseRepeats: true, digitsToAscii: true, lowercase: true, stripPunctuation: true,
};

const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g; // ZW*, bidi controls, BOM
const DIACRITICS = /[\u064B-\u065F\u0670\u06D6-\u06ED]/g;

/** Length-preserving: Arabic-Indic and Extended Arabic-Indic digits → ASCII (indices stay aligned for redaction). */
export function toAsciiDigits(s: string): string {
  return s.replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (d) => String.fromCharCode(48 + ((d.charCodeAt(0) - 0x0660) % 16)));
}

export function normalizeText(input: string, opts: NormalizeOptions = {}): string {
  const o = { ...DEFAULT_NORMALIZE, ...opts };
  let s = input.normalize('NFKC').replace(INVISIBLE, '');
  if (o.stripDiacritics) s = s.replace(DIACRITICS, '');
  if (o.stripTatweel) s = s.replace(/\u0640/g, '');
  if (o.unifyAlef) s = s.replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627');
  if (o.unifyYa) s = s.replace(/[\u0649\u06CC\u06D2]/g, '\u064A').replace(/\u06A9/g, '\u0643');
  if (o.unifyTaMarbuta) s = s.replace(/[\u0629\u06C0\u06C1\u06BE]/g, '\u0647');
  if (o.unifyHamza) s = s.replace(/\u0624/g, '\u0648').replace(/\u0626/g, '\u064A');
  if (o.digitsToAscii) s = toAsciiDigits(s);
  if (o.lowercase) s = s.toLowerCase();
  if (o.collapseRepeats) s = s.replace(/([\u0621-\u064A])\1{2,}/g, '$1').replace(/([a-z])\1{2,}/g, '$1$1');
  if (o.stripPunctuation) s = s.replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

export const tokenize = (normalized: string): string[] => (normalized === '' ? [] : normalized.split(' '));

/** Optimal-string-alignment distance (Damerau-Levenshtein, adjacent transpositions = 1). Returns max+1 when above `max`. */
export function editDistance(a: string, b: string, max: number): number {
  const A = Array.from(a);
  const B = Array.from(b);
  if (Math.abs(A.length - B.length) > max) return max + 1;
  let prev2: number[] = [];
  let prev: number[] = Array.from({ length: B.length + 1 }, (_, j) => j);
  for (let i = 1; i <= A.length; i++) {
    const cur: number[] = [i];
    let rowMin = i;
    for (let j = 1; j <= B.length; j++) {
      const cost = A[i - 1] === B[j - 1] ? 0 : 1;
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && A[i - 1] === B[j - 2] && A[i - 2] === B[j - 1]) v = Math.min(v, prev2[j - 2]! + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[B.length]!;
}

/** Edit budget by phrase length: short words must match exactly, long phrases tolerate typos. */
export const maxEditsFor = (len: number): number => (len <= 3 ? 0 : len <= 7 ? 1 : 2);

/** Common Arabic proclitics (و/ف + ب/ك/ل + ال). Allowed in FRONT of a keyword token in the TEXT (not in the rule). */
const PROCLITICS = ['ال', 'وال', 'بال', 'كال', 'فال', 'لل', 'ولل', 'فلل', 'و', 'ف', 'ب', 'ك', 'ل', 'وب', 'ول', 'فب', 'فل', 'وك', 'فك'];
const HAS_ARABIC = /[\u0621-\u064A]/;

export function tokenMatches(textToken: string, keywordToken: string): boolean {
  if (textToken === keywordToken) return true;
  if (!HAS_ARABIC.test(keywordToken)) return false;
  return PROCLITICS.some((p) => textToken === p + keywordToken);
}

/** Token-boundary phrase search with proclitic tolerance. Returns the start token index or -1. */
export function findPhrase(tokens: readonly string[], phrase: readonly string[]): number {
  if (phrase.length === 0) return -1;
  outer: for (let i = 0; i + phrase.length <= tokens.length; i++) {
    for (let j = 0; j < phrase.length; j++) if (!tokenMatches(tokens[i + j]!, phrase[j]!)) continue outer;
    return i;
  }
  return -1;
}
