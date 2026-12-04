"""Scores the converter against conversions made by hand.

For each drawing: the inch values in the hand-converted PDF (its text) are
the answer key. The tool's converted values (eval/run.eval.ts output) are
matched to them at the precision the hand conversion used.

  python3 eval/score.py pairs.json OUT_DIR [--show N]

Prints recall (hand-converted values the tool also produced), precision (tool
values that match a hand-converted one) and, for each miss, why: the value was
never read (OCR), read but not taken as a dimension, or converted to another
number.
"""
import json, os, re, subprocess, sys
from collections import Counter

NUM = r'(\d+(?:\.\d+)?|\.\d+)'
INCH_MARK = r'(?:"|\'\'|”|″|in\b|inch(?:es)?\b)'


def page_text(pdf):
    r = subprocess.run(['pdftotext', '-l', '1', pdf, '-'], capture_output=True, text=True, timeout=60)
    return r.stdout


def human_values(text):
    """Inch values written in a hand-converted drawing."""
    text = text.replace('’’', "''").replace(' ', ' ')
    says_inches = re.search(r'inch|in\.?\s*$|\bin\b', text, re.I | re.M) is not None
    vals = []
    for m in re.finditer(NUM + r'\s*(' + INCH_MARK + r'|mm\b|[a-zA-Z%°Ω]+)?', text):
        num, unit = m.group(1), (m.group(2) or '')
        before = text[max(0, m.start() - 1):m.start()]
        if before and (before.isalpha() and before not in 'xX×'):
            continue  # part of a code ("M18", "SS304")
        if re.fullmatch(INCH_MARK, unit, re.I):
            vals.append(num)
        elif not unit and says_inches and '.' in num and len(num.split('.')[1]) >= 2:
            vals.append(num)
    return vals


def nums(s):
    return [float(x) for x in re.findall(r'\d+(?:\.\d+)?|\.\d+', s or '')]


def decimals(s):
    return len(s.split('.')[1]) if '.' in s else 0


def close(t, h_str):
    h = float(h_str)
    d = decimals(h_str)
    return abs(t - h) <= 0.5 * 10 ** -d + 0.0016


def main():
    pairs = json.load(open(sys.argv[1]))
    out = sys.argv[2]
    show = int(sys.argv[sys.argv.index('--show') + 1]) if '--show' in sys.argv else 0
    tot_h = tot_hit = tot_t = tot_tok = 0
    why = Counter()
    fp_kinds = Counter()
    per = []
    for i, p in enumerate(pairs):
        f = f'{out}/{i}.json'
        if not os.path.exists(f):
            continue
        r = json.load(open(f))
        if 'error' in r:
            why['crash'] += 1
            continue
        H = human_values(page_text(p['conv']))
        if not H:
            continue
        tool = []  # (value, dim)
        for d in r['dims']:
            if d['converted']:
                for v in nums(d['converted'])[:3]:
                    tool.append((v, d))
        used = [False] * len(tool)
        hit = 0
        misses = []
        for h in H:
            k = next((k for k, (t, _) in enumerate(tool) if not used[k] and close(t, h)), None)
            if k is None:
                misses.append(h)
            else:
                used[k] = True
                hit += 1
        good_t = sum(used)
        # why each miss happened: what the original value would have been in mm
        lines = ' | '.join(l['text'] for l in r['lines'])
        line_nums = nums(lines)
        tokens = [x for d in r['dims'] for x in nums(d['token'])]
        for h in misses:
            mm = float(h) * 25.4
            tol = max(0.06, 0.5 * 10 ** -decimals(h) * 25.4 + 0.06)
            if any(abs(t - mm) <= tol for t in tokens):
                why['found, converted to another value'] += 1
            elif any(abs(t - mm) <= tol for t in line_nums):
                why['read, not taken as a dimension'] += 1
            else:
                why['not read (OCR) or not in mm'] += 1
        for k, (t, d) in enumerate(tool):
            if not used[k]:
                fp_kinds[re.sub(r'\d+(\.\d+)?', '#', d['text'])[:40]] += 1
        tot_h += len(H)
        tot_hit += hit
        tot_t += len(tool)
        tot_tok += good_t
        per.append((hit / len(H), i, len(H), hit, len(tool), good_t, misses[:8], r['orig'].split('/')[-1][:60]))
    print(f'drawings scored: {len(per)}')
    print(f'recall    {tot_hit}/{tot_h} = {tot_hit / max(1, tot_h):.1%}  (hand-converted values the tool produced)')
    print(f'precision {tot_tok}/{tot_t} = {tot_tok / max(1, tot_t):.1%}  (tool values matching a hand-converted one)')
    print('perfect drawings:', sum(1 for x in per if x[0] == 1), '/', len(per))
    print('misses by cause:', dict(why))
    if show:
        print('\nworst drawings:')
        for x in sorted(per)[:show]:
            print(f'  #{x[1]:3d} recall {x[0]:.0%} ({x[3]}/{x[2]}), tool {x[4]} values, missed {x[6]}  {x[7]}')
        print('\nmost common unmatched tool conversions (text shape):')
        for k, n in fp_kinds.most_common(show):
            print(f'  {n:3d}  {k}')


if __name__ == '__main__':
    main()
