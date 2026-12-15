import test from 'node:test';
import assert from 'node:assert/strict';
import { editDistance, normalizeText, toAsciiDigits, tokenMatches } from '../src/text/arabic.ts';
import { cosineSimilarity, evaluateKeywordRule, evaluateRules, semanticMatch, type KeywordRule } from '../src/engine/keyword.ts';

test('normalization: diacritics, tatweel, alef/ya variants, digits, punctuation, invisibles, case', () => {
  assert.equal(normalizeText('أَحْتَاجُ'), 'احتاج');
  assert.equal(normalizeText('مـــرحبـــا'), 'مرحبا');
  assert.equal(normalizeText('إلى آخر'), 'الي اخر');
  assert.equal(normalizeText('على'), 'علي');
  assert.equal(normalizeText('الرقم ٠٥٥١٢٣'), 'الرقم 055123');
  assert.equal(normalizeText('مرحبا، كيف الحال؟!'), 'مرحبا كيف الحال');
  assert.equal(normalizeText('ab\u200Dc\u200F'), 'abc');
  assert.equal(normalizeText('  Need   LAPTOP!!  '), 'need laptop');
  assert.equal(normalizeText('ممكننننن'), 'ممكن');
  assert.equal(normalizeText('coool'), 'cool');
  assert.equal(normalizeText('صيانة', { unifyTaMarbuta: true }), 'صيانه');
  assert.equal(toAsciiDigits('٠١٢٣٤٥٦٧٨٩۰۹').length, 12);
  assert.equal(toAsciiDigits('٠١٢٣٤٥٦٧٨٩۰۹'), '012345678909');
});

test('normalization keeps diacritics as part of words when stripping is disabled (no word splitting)', () => {
  assert.equal(normalizeText('كَتَبَ', { stripDiacritics: false }), 'كَتَبَ');
});

test('edit distance: transposition = 1, early exit above budget', () => {
  assert.equal(editDistance('laptop', 'laptpo', 2), 1);
  assert.equal(editDistance('صيانة', 'صيانه', 2), 1);
  assert.equal(editDistance('abc', 'xyz', 1), 2);
  assert.equal(editDistance('short', 'muchlongerword', 2), 3);
});

test('proclitics are tolerated in front of a keyword token (ال، لل، و، ب ...)', () => {
  assert.equal(tokenMatches('اللابتوب', 'لابتوب'), true);
  assert.equal(tokenMatches('للابتوب', 'لابتوب'), true);
  assert.equal(tokenMatches('وللابتوب', 'لابتوب'), true);
  assert.equal(tokenMatches('تابتوب', 'لابتوب'), false);
  assert.equal(tokenMatches('xlaptop', 'laptop'), false); // no proclitics for Latin
});

const laptop: KeywordRule = {
  id: 'r-laptop', intent: 'LAPTOP_MAINTENANCE',
  keywords: ['صيانة لابتوب', 'اصلاح لابتوب', 'laptop repair'], synonyms: ['تصليح لاب'],
};

test('keyword: exact / normalized / proclitic / elongation / fuzzy / english', () => {
  const t = (s: string) => evaluateKeywordRule(s, laptop);
  assert.equal(t('صيانة لابتوب').matchType, 'EXACT');
  assert.equal(t('أحتاج صيانة لابتوب بسرعة').matchType, 'NORMALIZED');
  assert.equal(t('ابغى صيانة اللابتوب').matched, true);
  assert.equal(t('محتاج صيانننننة لابتوب').matched, true);
  const fuzzy = t('عندي مشكلة، احتاج صيانه لابتوب');
  assert.equal(fuzzy.matchType, 'FUZZY');
  assert.ok(fuzzy.matched && fuzzy.keywordSimilarity > 0.9 && fuzzy.keywordSimilarity < 1);
  assert.equal(t('Need LAPTOP   repair!!').matchType, 'NORMALIZED');
  assert.equal(t('need laptp repair').matchType, 'FUZZY');
  assert.equal(t('تصليح لاب الان').matchType, 'SYNONYM');
  assert.equal(t('مرحبا كيف حالك').matched, false);
});

test('scores are separate: matchScore (0..100) vs keywordSimilarity (0..1)', () => {
  const r = evaluateKeywordRule('احتاج صيانة لابتوب', laptop);
  assert.ok(r.matchScore >= 85 && r.matchScore <= 100);
  assert.ok(r.keywordSimilarity <= 1);
});

test('negative signals can push a match under the threshold; positive signals raise it', () => {
  const rule: KeywordRule = { ...laptop, negativeSignals: [{ phrase: 'اعلان', weight: 40 }], positiveSignals: [{ phrase: 'عاجل', weight: 8 }] };
  const ad = evaluateKeywordRule('اعلان: صيانة لابتوب باسعار مخفضة', rule);
  assert.equal(ad.matched, false);
  assert.deepEqual(ad.excludedSignals, ['اعلان']);
  const urgent = evaluateKeywordRule('عاجل احتاج صيانة لابتوب', rule);
  assert.ok(urgent.matched);
  assert.deepEqual(urgent.matchedSignals, ['عاجل']);
});

test('excluded phrases veto the rule; context rules require phrases before/after the match', () => {
  const rule: KeywordRule = { ...laptop, excludedPhrases: ['هل تقدمون'], contextMode: 'BEFORE', requireBefore: ['احتاج', 'ابغى', 'ابي', 'اريد'] };
  const vetoed = evaluateKeywordRule('هل تقدمون صيانة لابتوب؟', rule);
  assert.deepEqual([vetoed.matched, vetoed.excludedBy], [false, 'هل تقدمون']);
  assert.equal(evaluateKeywordRule('احتاج صيانة لابتوب', rule).matched, true);
  const noCtx = evaluateKeywordRule('صيانة لابتوب متوفرة عندنا', rule);
  assert.deepEqual([noCtx.matched, noCtx.contextOk], [false, false]);
  const after: KeywordRule = { ...laptop, contextMode: 'AFTER', requireAfter: ['اليوم'] };
  assert.equal(evaluateKeywordRule('صيانة لابتوب اليوم', after).matched, true);
  assert.equal(evaluateKeywordRule('اليوم صيانة لابتوب', after).matched, false);
});

test('mode restriction: PARTIAL only matches inside a longer token; short words never fuzzy-match', () => {
  const partial: KeywordRule = { id: 'p', keywords: ['كمبيوتر'], modes: ['PARTIAL'] };
  assert.equal(evaluateKeywordRule('عندي كمبيوترات كثيرة', partial).matchType, 'PARTIAL');
  const short: KeywordRule = { id: 's', keywords: ['شاحن'], modes: ['FUZZY'] };
  assert.equal(evaluateKeywordRule('شاخن', short).matched, true);  // 4 letters: 1 edit allowed
  const tiny: KeywordRule = { id: 't', keywords: ['حب'], modes: ['FUZZY'] };
  assert.equal(evaluateKeywordRule('حل', tiny).matched, false);     // 2 letters: exact only
});

test('evaluateRules returns only matches sorted by score; semantic helpers', () => {
  const other: KeywordRule = { id: 'r2', keywords: ['سعر كمبيوتر'] };
  const res = evaluateRules('كم سعر كمبيوتر وصيانة لابتوب', [other, laptop]);
  assert.equal(res.length, 2);
  assert.ok(res[0]!.matchScore >= res[1]!.matchScore);
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([1], [1, 2]), 0);
  assert.equal(semanticMatch([1, 0], [[0.99, 0.1], [0, 1]]).matched, true);
  assert.equal(semanticMatch([1, 0], [[0, 1]]).matched, false);
});
