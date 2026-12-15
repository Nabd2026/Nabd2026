#!/usr/bin/env python3
"""Rebuilds prompt/NABD_AI_MASTER_PROMPT_v2_FULL.md and prompt/APPENDIX_REFERENCE_SOURCE.md.

Inputs : prompt/original/*.v1.md (the untouched v1 prompt) + prompt/parts/*.md (v2 text) + reference-implementation/ (code).
Syntax : {{code:<path relative to reference-implementation>|from=<substring>|until=<substring>|title=<text>}}
         `from`  = first line containing the substring (inclusive) · `until` = next line containing it (exclusive) · both optional.
The build FAILS LOUDLY if an anchor does not resolve, so the prompt can never show stale or missing code.
"""
import re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
KIT = ROOT.parent
REF = KIT / 'reference-implementation'
ORIG = (ROOT / 'original' / 'NABD_AI_WhatsApp_QR_Edition_Professional_Prompt.v1.md').read_text(encoding='utf-8').split('\n')
LANG = {'.ts': 'ts', '.tsx': 'tsx', '.sql': 'sql', '.json': 'json', '.mjs': 'js', '.md': 'md', '.yml': 'yaml', '.css': 'css'}

def part(name):
    return (ROOT / 'parts' / name).read_text(encoding='utf-8').rstrip('\n').split('\n') + ['']

def headings(lines):
    """(index, level, text) of markdown headings that are OUTSIDE code fences."""
    out, fence = [], False
    for i, l in enumerate(lines):
        if l.startswith('```'): fence = not fence
        m = None if fence else re.match(r'^(#{1,6}) (.*)', l)
        if m: out.append((i, len(m.group(1)), m.group(2)))
    return out

def shift(lines, n=1, tag_first=None):
    out, fence, first = [], False, True
    for l in lines:
        if l.startswith('```'): fence = not fence
        m = None if fence else re.match(r'^(#{1,6}) (.*)', l)
        if m:
            h = '#' * min(6, len(m.group(1)) + n)
            suffix = f' `{tag_first}`' if (first and tag_first) else ''
            first = False
            out.append(f'{h} {m.group(2)}{suffix}')
        else:
            out.append(l)
    return out

# ---- split the original into numbered top-level sections ----
H = headings(ORIG)
tops = [(i, t) for i, lvl, t in H if lvl == 1 and re.match(r'^\d+\.', t)]
SEC = {}
for k, (i, t) in enumerate(tops):
    n = int(re.match(r'^(\d+)\.', t).group(1))
    SEC[n] = (i, tops[k + 1][0] if k + 1 < len(tops) else len(ORIG))
assert sorted(SEC) == list(range(0, 39)), f'expected sections 0..38, got {sorted(SEC)}'

def replace_sub(lines, pattern, repl_lines):
    hs = headings(lines)
    for k, (i, lvl, t) in enumerate(hs):
        if re.match(pattern, t) and lvl == 2:
            end = next((j for j, l2, _ in hs[k + 1:] if l2 <= 2), len(lines))
            return lines[:i] + repl_lines + lines[end:]
    raise SystemExit(f'subsection not found: {pattern}')

REPLACE = {4: (r'^4\.3 ', 'r43.md'), 7: (r'^7\.2 ', 'r72.md'), 8: (r'^8\.2 ', 'r82.md')}
ADDENDA = {0: ['a00.md'], 3: ['a03.md'], 4: ['a04.md'], 6: ['a06.md'], 9: ['a09.md'], 11: ['a11.md'], 12: ['a12.md'], 13: ['a13.md'],
           17: ['a17.md'], 21: ['a21.md'], 18: ['a18.md'], 19: ['a19.md'], 24: ['a24.md'], 30: ['a30.md'], 31: ['a31.md'], 34: ['a34.md'], 37: ['a37.md'], 38: ['a38.md']}

out = []
out += part('00_front.md')
out += part('01_compliance.md')
out += ['# الجزء C — النص التنفيذي الكامل (v1 محفوظ + ترقيات v2)', '',
        '> الأقسام 0 إلى 38 أدناه هي نص **v1 كما هو** (وسم `[v1]`)، وقد استُبدلت ثلاثة أقسام فرعية صارت قديمة (4.3 و7.2 و8.2 — وسم `⚠ تصحيح v2`)، وأُلحقت بعد الأقسام المعنية إضافات `⬆ v2` بكودها المرجعي. حيث تتعارض إضافة v2 مع نص v1 **تغلب إضافة v2**.', '']
for n in range(0, 39):
    a, b = SEC[n]
    seg = ORIG[a:b]
    if n in REPLACE:
        pat, f = REPLACE[n]
        seg = replace_sub(seg, pat, part(f))
    out += shift(seg, 1, tag_first='[v1]')
    if out and out[-1] != '': out.append('')
    for f in ADDENDA.get(n, []):
        out += part(f)
out += part('08_future.md')

text = '\n'.join(out)

# ---- resolve {{code:...}} directives ----
def resolve(m):
    path, *opts = m.group(1).split('|')
    o = {}
    for x in opts:
        k, _, v = x.partition('=')
        o[k.strip()] = v
    f = REF / path.strip()
    if not f.exists(): raise SystemExit(f'code include: missing file {path}')
    lines = f.read_text(encoding='utf-8').split('\n')
    s, e = 0, len(lines)
    if 'from' in o:
        s = next((i for i, l in enumerate(lines) if o['from'] in l), None)
        if s is None: raise SystemExit(f'code include: anchor from={o["from"]!r} not found in {path}')
    if 'until' in o:
        e = next((i for i in range(s + 1, len(lines)) if o['until'] in lines[i]), None)
        if e is None: raise SystemExit(f'code include: anchor until={o["until"]!r} not found in {path}')
    body = lines[s:e]
    while body and body[-1].strip() == '': body.pop()
    title = o.get('title', path)
    lang = LANG.get(Path(path).suffix, '')
    return f'**🔗 كود — {title}** (`{path.strip()}`)\n\n```{lang}\n' + '\n'.join(body) + '\n```'

text = re.sub(r'\{\{code:([^}]+)\}\}', resolve, text)
if '{{' in text: raise SystemExit('unresolved directive left in output')
target = ROOT / 'NABD_AI_MASTER_PROMPT_v2_FULL.md'
target.write_text(text + '\n', encoding='utf-8')
blocks = text.count('\n```') // 2
print(f'master prompt: {len(text.encode("utf-8")) // 1024} KB · {text.count(chr(10))} lines · {blocks} code blocks')

# ---- appendix: every reference source file in one readable document ----
files = sorted([p for p in REF.rglob('*') if p.is_file() and 'node_modules' not in p.parts and p.suffix in LANG
                and p.name != 'package-lock.json'])
app = ['# ملحق: الكود المرجعي الكامل (مولَّد آليًا)', '',
       'مستند واحد يحوي كل ملفات `reference-implementation/` للقراءة المتصلة. المرجع الفعلي هو الملفات نفسها.', '']
for p in files:
    rel = p.relative_to(REF).as_posix()
    app += [f'## `{rel}`', '', f'```{LANG[p.suffix]}', p.read_text(encoding="utf-8").rstrip('\n'), '```', '']
(ROOT / 'APPENDIX_REFERENCE_SOURCE.md').write_text('\n'.join(app), encoding='utf-8')
print(f'appendix: {len(files)} files · {(ROOT / "APPENDIX_REFERENCE_SOURCE.md").stat().st_size // 1024} KB')
