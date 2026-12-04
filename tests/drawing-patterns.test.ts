// Shapes of text seen on real heater drawings and how they were converted by
// hand. The texts here are made up; only their shapes come from the drawings.
import { describe, expect, it } from 'vitest';
import { findLengthTokens, replacementText, type Dimension } from '../src/dimensions';
import { fixNumbers } from '../src/ocr/preprocess';
import { DEFAULT_SETTINGS, type ConversionSettings } from '../src/units';

const values = (text: string, ctx = {}) => findLengthTokens(text, ctx).map((t) => text.slice(t.start, t.end));
const inch: ConversionSettings = { ...DEFAULT_SETTINGS, target: 'in', decimals: 3 };
function convert(text: string, ctx = {}) {
  const dims = findLengthTokens(text, ctx);
  let out = text;
  for (const t of [...dims].reverse()) {
    const d = { ...t, id: 'd', textId: 't', original: text.slice(t.start, t.end) } as Dimension;
    out = out.slice(0, t.start) + replacementText(d, text, inch, 'mm') + out.slice(t.end);
  }
  return out;
}

describe('tolerances', () => {
  it.each([
    // the signs stay as written; only the numbers change
    ['31.75(-0.05,+0.00)', ['31.75', '0.05', '0.00']],
    ['Dia 12.5mm(+0.1,-0.05mm)', ['12.5mm', '0.1', '0.05mm']],
    ['44.45±0.1', ['44.45', '0.1']],
    ['50.80-0.02', ['50.80', '0.02']],
  ])('%s', (text, want) => {
    expect(values(text).map((v) => v.replace(/\s/g, ''))).toEqual(want);
  });

  it('converts the tolerance with the value', () => {
    const out = convert('31.75(-0.05,+0.00)');
    expect(out).toContain('1.250');
    expect(out).toContain('0.002');
    expect(out).toContain('0.000');
  });
});

describe('labels and places that say a value is a length', () => {
  it.each([
    ['C-Z 57.2', ['57.2']],
    ['OAL 812.8', ['812.8']],
    ['OAL1625.6mm', ['1625.6mm']],
    ['Flexible riser 900mm', ['900mm']],
    ['Flexible riser1120mm', ['1120mm']],
    ['162.0-165.0mm', ['162.0', '165.0mm']],
    ['101.6~104.8', ['101.6', '104.8']],
    ['2×11.1 Thr holes', ['11.1']],
    ['-2×Ø7.9v23.9', ['7.9', '23.9']],
    ['-2×Ø7.5 23.9', ['7.5', '23.9']],
    ['3/8-16UNC T19.05', ['19.05']],
    ['8XR4.8', ['4.8']],
    ['C1.5', ['1.5']],
  ])('%s', (text, want) => {
    expect(values(text, { ocr: true })).toEqual(want);
  });

  it.each([
    ['Pitch 12 u', []], // a unit the tool does not know
    ['M12', []],
    ['120V', []],
    ['52mm(2)', ['52mm']], // a count in brackets
    ['12×∅6', ['6']],
  ])('%s', (text, want) => {
    expect(values(text, { ocr: true })).toEqual(want);
  });
});

describe('lone digits read by OCR', () => {
  it('are balloons or counts, unless labelled', () => {
    expect(values('4', { ocr: true })).toEqual([]);
    expect(values('4')).toEqual(['4']); // real text in a drawing is trusted
    expect(values('4', { ocr: true, unitNote: true })).toEqual(['4']); // "Lengths in mm"
    expect(values('6.5', { ocr: true })).toEqual(['6.5']);
  });
});

describe('OCR number clean-up', () => {
  it.each([
    ['9. 98mm', '9.98mm'],
    ['0107.9', 'Ø107.9'],
    ['ØØ31.8', 'Ø31.8'],
    ['Ø033.3', 'Ø33.3'],
    ['203.2mn', '203.2mm'],
    ['OAL1625.6mmmm', 'OAL1625.6mm'],
    ['Ø37.Ø', 'Ø37.0'],
    ['-892.2-', '892.2'],
    ['23.91.6mm', '23.9 1.6mm'],
    ['TUB-012061-01', 'TUB-012061-01'],
  ])('%s', (text, want) => {
    expect(fixNumbers(text)).toBe(want);
  });
});
