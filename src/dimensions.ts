// Finds length values inside drawing text and rewrites them in another unit.
//
// A drawing text becomes clickable when it holds a length:
//   * a number with an explicit length unit anywhere in the text
//     ("305mm Silicone wire leads", "Dia 22.3mm(X8)", "OD<=148mm"), or
//   * a bare number when the text is nothing but a dimension
//     ("88.9", "R 25.4", "Ø12", "2X R5"), or
//   * any number inside the text of a real DXF/DWG DIMENSION entity.
// Angles, thread and pipe sizes, counts, voltages, powers and material grades
// are left alone ("112°", '3/4"NPT', "#10-32", "(X8)", "480V", "304SS").

import type { Drawing, Entity, LengthUnit, TextEntity } from './model';
import { formatCustom, formatLength, MM_PER, parseFactor, settingsKey, toMm, type ConversionSettings, type CustomUnit } from './units';

export type DimKind = 'linear' | 'radius' | 'diameter';

export interface LengthToken {
  /** Range of number + unit inside the text. */
  start: number;
  end: number;
  value: number;
  /** Unit written in the text, null when the value is unit-less. */
  unit: LengthUnit | null;
  /** A space separated number and unit ("381 mm"). */
  spaced: boolean;
  kind: DimKind;
  /** Unit borrowed from a neighbour ("100x50mm"): output the number only. */
  noLabel?: boolean;
  /** Written with a decimal comma ("1504,68"): the converted value keeps it. */
  comma?: boolean;
  /** Written as feet and inches ("5'-3 1/2\""): value is in inches. */
  compound?: boolean;
  /** The custom unit's suffix written after the value ("12 u"); unit is then null. */
  suffix?: string;
  /** A tolerance ("(-0.05,+0.00)", "±0.5", "50.80-0.02"): its sign stays in the text, 0 is allowed. */
  tolerance?: boolean;
}

export interface Dimension extends LengthToken {
  /**
   * In a box the user drew: the user's choice comes first. It converts in
   * any case, whatever unit or suffix is written with it.
   */
  manual?: boolean;
  /** A translation of the whole text written over a box (override.text holds it). */
  translated?: boolean;
  id: string;
  textId: string;
  original: string;
  converted?: { text: string; key: string };
  /** Settings for this dimension only, set in the dimension list. */
  override?: DimensionOverride;
}

export interface DimensionOverride {
  /** Text typed by the user: used as the converted text as it is. */
  text?: string;
  /** Diameter sign in front of the converted value: true = add it, false = take it out. */
  diameter?: boolean;
  /** Decimal places for this value (instead of the setting). */
  decimals?: number;
  /** Fraction rounding for this value (fractional inches, feet and inches). */
  denominator?: number;
  /** The unit the value is written in, whatever the drawing or the settings say. */
  unit?: LengthUnit;
  /** The language `text` is in, when it is a translation (a code such as "en" or "ja"). */
  lang?: string;
}

/** The settings a dimension is converted with: the global ones, with its own decimals or rounding. */
export function settingsFor(d: Dimension, s: ConversionSettings): ConversionSettings {
  const o = d.override;
  if (!o || (o.decimals === undefined && o.denominator === undefined)) return s;
  return { ...s, ...(o.decimals !== undefined ? { decimals: o.decimals } : {}), ...(o.denominator !== undefined ? { denominator: o.denominator } : {}) };
}

/** The value as it is to be read: in the unit the user chose for it, if any. */
export function effectiveToken<T extends LengthToken>(d: T & { override?: DimensionOverride }): T {
  const u = d.override?.unit;
  return u ? { ...d, unit: u, suffix: undefined } : d;
}

/** A diameter sign (and one space) right before position `at` of `text`, or null. */
export function diameterSignBefore(text: string, at: number): { start: number; sign: string } | null {
  const m = /(?:[\u00d8\u00f8\u2300\u2205\u03c6\u03a6]|%%c)\s?$/i.exec(text.slice(Math.max(0, at - 4), at));
  return m ? { start: at - m[0].length, sign: m[0] } : null;
}

/** True when the value of `d` is written with a diameter sign. */
export function hasDiameterSign(d: { start: number }, text: string): boolean {
  return !!diameterSignBefore(text, d.start);
}

/**
 * Where the text a conversion replaces starts. Normally at the value; when the
 * user chose to add or take out the diameter sign, a sign before the value is
 * replaced too.
 */
export function replaceStart(d: Dimension, text: string): number {
  if (d.override?.diameter === undefined) return d.start;
  return diameterSignBefore(text, d.start)?.start ?? d.start;
}

// A unit word is not followed by a letter, except "x" and a number (6inx45°,
// 10mmx20mm). A unit sign may be ("3/8\"THRU": OCR often drops that space).
const UNIT_RE = /^(\s?)((?:mm|cm|m|inches|inch|in\.?|ft\.?|feet)(?![a-wyz]|x(?!\s?\d))|"|\u201d|\u2033|'|\u2019|\u2032)/;
const UNIT_OF: Record<string, LengthUnit> = {
  mm: 'mm', cm: 'cm', m: 'm', in: 'in', 'in.': 'in', inch: 'in', inches: 'in', '"': 'in', '\u201d': 'in', '\u2033': 'in',
  ft: 'ft', 'ft.': 'ft', feet: 'ft', "'": 'ft', '\u2019': 'ft', '\u2032': 'ft',
};
const PIPE_THREAD_RE = /^\s?-?\s?(NPTF?|NPSM?|BSPP?|BSPT|UNE?F|UNC|UN|G\d)/i;
const DEGREE_RE = /^\s?(\u00b0|\u00ba|%%d|deg\b)/i;
/**
 * What may remain around the numbers of a text that is "just a dimension".
 * Diameter signs: Ø, ⌀, ∅, φ, Φ, ø and AutoCAD's %%c; after one, a fit class ("Ø30 H7").
 */
const LABEL_WORD = /^(?:OAL|riser|length|lg|thk|thickness|width|height|depth|pitch|gap|spacing|OD|ID|strip|spacer)$/i;
const STANDALONE_RE =
  /^(?:\s|S?R\b|S?R(?=\s|=|$)|\u00d8|\u00f8|\u2300|\u2205|\u03c6|\u03a6|%%c|DIA\.?|D(?=\s|=|:)|=|:|\uff1a|\(|\)|\[|\]|<|>|\u2264|\u2265|\u00b1|~|\u2248|[X\u00d7]\s?\d+|\d+\s?[X\u00d7]|\d+\s?PL(?:CS)?\.?|TYP\.?|REF\.?|MAX\.?|MIN\.?|THRU|EQ\.?\s?SP\.?|DEEP|\.(?=\s*$)|(?<=[\u00d8\u2300\u2205\u03c6\u03a6]\s?\d*\s?)[A-HJKMNP-Za-hjkmnp-z]{1,2}\d{1,2}(?:\/[A-HJKMNP-Za-hjkmnp-z]{1,2}\d{1,2})?)*$/i;

function kindFromPrefix(before: string): DimKind {
  const tail = before.slice(-8);
  if (/(?:^|[^A-Za-z])S?R\s*[=:]?\s*$/.test(tail)) return 'radius';
  if (/(\u00d8|\u00f8|\u2300|\u2205|\u03c6|\u03a6|%%c|dia\.?|(?:^|[^A-Za-z])D)\s*[=:\uff1a]?\s*$/i.test(tail)) return 'diameter';
  return 'linear';
}

interface Candidate extends LengthToken {
  /** false = only acceptable when the text is standalone or a DIMENSION. */
  hasUnit: boolean;
  /** Its place says it is a length ("OAL 1625.6", "2×Ø7.9↧23.9", "4×11.1 Thr holes"). */
  sure?: boolean;
}

/** A standard unit written as `suffix` ("mm", "in", '"'), or null for a suffix of the user's own. */
export function knownUnit(suffix: string): LengthUnit | null {
  const t = suffix.trim();
  return UNIT_OF[t] ?? UNIT_OF[t.toLowerCase()] ?? null;
}

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------------------------------------------------------------- fractions and feet-inches

/** Fraction characters: ½ ⅓ ⅔ ¼ ¾ ⅕ ⅖ ⅗ ⅘ ⅙ ⅚ ⅛ ⅜ ⅝ ⅞. */
const VULGAR: Record<string, number> = {
  '\u00bd': 1 / 2, '\u2153': 1 / 3, '\u2154': 2 / 3, '\u00bc': 1 / 4, '\u00be': 3 / 4, '\u2155': 1 / 5, '\u2156': 2 / 5, '\u2157': 3 / 5,
  '\u2158': 4 / 5, '\u2159': 1 / 6, '\u215a': 5 / 6, '\u215b': 1 / 8, '\u215c': 3 / 8, '\u215d': 5 / 8, '\u215e': 7 / 8,
};
const VUL = `[${Object.keys(VULGAR).join('')}]`;
/** "/" and the fraction and division slashes that fonts and OCR produce. */
const SL = '[/\\u2044\\u2215]';
const FRAC = `(?:\\d+${SL}\\d+|${VUL})`;
/** A number of inches: "3 3/8", "3-3/8", "3⅜", "3/8", "3.375". */
const INCH_VAL = `(?:\\d+(?:\\s+|-|(?=${VUL}))${FRAC}|${FRAC}|\\d+(?:\\.\\d+)?)`;
const NOT_WORD = '(?![A-WYZa-wyz]|[xX](?!\\s?\\d))';
const INCH_U = `\\s?(?:"|\u201d|\u2033|''|(?:in\\.?|inch(?:es)?)${NOT_WORD})`;
const FT_U = `\\s?(?:'|\u2019|\u2032|ft\\.?|feet|foot)${NOT_WORD}`;
/** Feet and inches ("5'-3 1/2\"", "5' 6\"", "5 ft 6 in"), fractional inches ("3 3/8\""), or a bare fraction ("3 3/8"). */
const IMPERIAL_RE = new RegExp(
  `(\\d+(?:\\.\\d+)?)(${FT_U})\\s?(?:-\\s?)?(${INCH_VAL})(${INCH_U})` + // 1-4: feet-inches
    `|((?:\\d+(?:\\s+|-|(?=${VUL})))?${FRAC})(${INCH_U})?`, // 5-6: a fraction, in inches or bare
  'giu',
);

/** "3/8" -> 0.375, "⅜" -> 0.375; an OCR-merged "33/8" (no space) -> 3.375. */
function fractionValue(f: string): number {
  if (VULGAR[f] !== undefined) return VULGAR[f];
  const [ns, ds] = f.split(/[/\u2044\u2215]/);
  const den = Number(ds);
  // drawings do not write improper fractions: "33/8" is 3 3/8, "115/16" is 1 15/16
  if (ns.length >= 2 && Number(ns) >= den && (den & (den - 1)) === 0) {
    for (let k = ns.length - 1; k >= 1; k--) {
      const num = Number(ns.slice(ns.length - k));
      if (num > 0 && num < den && num % 2 === 1) return Number(ns.slice(0, ns.length - k)) + num / den;
    }
  }
  return Number(ns) / den;
}

/** "3 3/8" -> 3.375, "3-3/8", "3⅜", "3/8", "3.375". */
export function inchValue(s: string): number {
  const t = s.trim();
  const m = new RegExp(`^(\\d+)(?:\\s+|-|(?=${VUL}))(${FRAC})$`, 'u').exec(t);
  if (m) return Number(m[1]) + fractionValue(m[2]);
  if (new RegExp(`^${FRAC}$`, 'u').test(t)) return fractionValue(t);
  return parseFloat(t);
}

/** A thread or pipe size follows: 3/4"NPT, 5/8"-18UNF, 1/4-20 UNC. */
const isThread = (rest: string) => PIPE_THREAD_RE.test(rest) || /^\s?-\s?\d+\s?-?\s?(?:UNC|UNF|UNEF|UNS|UN|NC|NF)\b/i.test(rest);

/** Values written as fractions or feet and inches: the ordinary scan cannot read them. */
function imperialTokens(text: string): Candidate[] {
  const out: Candidate[] = [];
  IMPERIAL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = IMPERIAL_RE.exec(text))) {
    const s = m.index;
    const e = s + m[0].length;
    const prev = text[s - 1] ?? '';
    const rest = text.slice(e);
    // part of a longer number, a size code (#10-24) or a date (1/2/2024)
    if (/[\d.#/\u2044]/.test(prev) || /^[/\u2044]\d/.test(rest)) continue;
    const before = text.slice(0, s);
    if (/[A-Za-z]$/.test(before) && !/(?:^|[^A-Za-z])(?:S?R|dia)$/i.test(before)) continue;
    if (m[1] !== undefined) {
      // feet and inches: one length, in inches
      if (isThread(rest)) continue;
      const value = Number(m[1]) * 12 + inchValue(m[3]);
      if (!(value > 0)) continue;
      out.push({ start: s, end: e, value, unit: 'in', spaced: false, kind: kindFromPrefix(before), hasUnit: true, compound: true });
    } else {
      const value = inchValue(m[5]);
      if (!(value > 0) || !Number.isFinite(value)) continue;
      if (m[6] !== undefined) {
        if (isThread(rest)) continue; // 3/4"NPT, 5/8"-18UNF
        out.push({ start: s, end: e, value, unit: 'in', spaced: /^\s/.test(m[6]), kind: kindFromPrefix(before), hasUnit: true });
      } else {
        // a bare fraction: a length only in a text that is just a dimension (like bare numbers)
        if (/^[A-Za-z%\u00b0]/.test(rest) || /^\s?-\s?\d/.test(rest) || DEGREE_RE.test(rest) || isThread(rest)) continue; // 3/4NPT, 1/4-20, 1/2°
        out.push({ start: s, end: e, value, unit: null, spaced: false, kind: kindFromPrefix(before), hasUnit: false });
      }
    }
  }
  return out;
}

function scan(text: string, customSuffix?: string): Candidate[] {
  // a suffix of the user's own counts as a unit ("12 u", "3pt")
  const own = customSuffix?.trim() && !knownUnit(customSuffix) ? new RegExp(`^(\\s?)(${escRe(customSuffix.trim())})(?![A-Za-z])`, 'i') : null;
  const out: Candidate[] = imperialTokens(text);
  const taken = out.map((c) => [c.start, c.end]);
  const re = /\d+(?:\.\s?\d+)?|\.\d+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const s = m.index;
    const e = s + m[0].length;
    // already read as part of a fraction or a feet-inch value
    if (taken.some(([a, b]) => s >= a && s < b)) continue;
    const prev = text[s - 1] ?? '';
    const prev2 = text[s - 2] ?? '';
    const before = text.slice(0, s);
    if (prev === '.' || prev === '#' || prev === '/' || text[e] === '/') continue;
    // the second value of "3-5", "12:30" (but "162.0-165.0mm" is a range of two lengths)
    if ((prev === '-' || prev === ':' || prev === '~') && /[\d"'\u201d]/.test(prev2)) {
      const first = /(\d+(?:\.\d+)?)\s?[-~]$/.exec(before);
      const isRange = prev !== ':' && first && (prev === '~' || UNIT_RE.test(text.slice(e))) && parseFloat(m[0]) >= parseFloat(first[1]);
      if (!isRange) continue;
    }
    let sure = false;
    const decimal = m[0].includes('.');
    if (/[A-Za-z]/.test(prev)) {
      const word = /([A-Za-z]+)$/.exec(before)?.[1] ?? '';
      // the depth of a hole or thread: "Ø7.9↧23.9" (OCR reads ↧ as v, V or T), "5/16-18UNC T16"
      const depth = /(?:\d\.?|UN[CFE]F?)\s?[TVv]$/.test(before) && /[\u00d8\u2205\u2300\u00d7xX]|UN[CFE]/.test(before);
      if (depth || (LABEL_WORD.test(word) && (decimal || UNIT_RE.test(text.slice(e)))) || (/^[LC]$/.test(word) && decimal && !/[A-Za-z]{2}$/.test(before))) {
        sure = true;
      } else if (/^[xX]$/.test(word)) {
        // "100x50" is a size (both lengths); "X8" is a count.
        if (!/\d\s?$/.test(before.slice(0, -1))) continue;
      } else if (!/(?:^|[xX])S?R$/.test(word) && !/^dia$/i.test(word) && !/%%c$/i.test(before)) continue; // M6, PN12, REV3 ... (not %%c12, AutoCAD's Ø12)
    }
    if (prev === '\u00d7' && !/\d\s?$/.test(before.slice(0, -1))) continue;
    let rest = text.slice(e);
    let unit: LengthUnit | null = null;
    let spaced = false;
    let end = e;
    let suffix: string | undefined;
    const om = own?.exec(rest);
    const um = om ? null : UNIT_RE.exec(rest);
    if (om) {
      suffix = om[2];
      spaced = om[1].length > 0;
      end = e + om[0].length;
      rest = text.slice(end);
    } else if (um) {
      unit = UNIT_OF[um[2]];
      spaced = um[1].length > 0;
      end = e + um[0].length;
      rest = text.slice(end);
    }
    if (DEGREE_RE.test(rest)) continue;
    // a count of features: "12×∅6" (12 holes of ∅6), "2×5/16-28" (2 threaded holes)
    if (unit === null && !suffix && /^\s?[xX\u00d7]\s?(?:[\u00d8\u00f8\u2300\u2205\u03c6\u03a6]|%%c|R\s?\d|M\d|\d+\s?\/\s?\d+\s?-\s?\d)/i.test(rest)) continue;
    // the custom suffix with a prefix ("3.5 kV" when the unit is V) is another unit
    if (!suffix && own && new RegExp(`^\\s?[A-Za-z\u00b5]{1,2}${escRe(customSuffix!.trim())}(?![A-Za-z])`, 'i').test(rest)) continue;
    let borrowed = false;
    if (unit === null && !suffix) {
      // 120V, 304SS, 18UNF, 8X (but "11.1 Thr holes", "6.5 THRU")
      if (/^[A-Za-z%]/.test(rest) && !/^[xX\u00d7]\s?\d/.test(rest) && !/^(?:thr|thru\b|deep\b|dp\b|typ\b|ref\b)/i.test(rest) && !(/^[TVv]\d/.test(rest) && /[\u00d8\u2205\u2300]\s?$/.test(before))) continue;
      // a count in brackets after a value: "52mm(2)", "(15)"
      if (prev === '(' && /^\)/.test(rest) && !m[0].includes('.')) continue;
      const range = /^\s?[-~\u2013]\s?(\d+(?:\.\d+)?)\s?(mm|cm|in(?:ch(?:es)?)?\b|")/.exec(rest);
      const tol = /^\s?-\s?(\d*\.\d+)/.exec(rest);
      if (range && parseFloat(range[1]) >= parseFloat(m[0].replace(/\s/g, ''))) {
        // "162.0-165.0mm", "3.0~3.2mm": a range; the first value takes the unit of the second
        unit = UNIT_OF[range[2].replace(/^inch(es)?$/, 'in')] ?? null;
        borrowed = true;
      } else if (tol && parseFloat(tol[1]) < 0.25 * parseFloat(m[0].replace(/\s/g, ''))) {
        // "50.80-0.02", "R19.1-1.50": a value and its tolerance (found below)
      } else if (/^\s?[-:/]\s?\d/.test(rest)) continue; // ranges, dates, ratios
    } else {
      if (unit === 'in' && PIPE_THREAD_RE.test(rest)) continue; // 1.5"NPT
      if (unit === 'ft' && /^\s?-\s?\d/.test(rest)) continue; // 5'-3" compound values are not parsed
    }
    const value = parseFloat(m[0].replace(/\s/g, ''));
    // a length of 0 is never a dimension (usually a circle or "O" read as a digit)
    if (!Number.isFinite(value) || value === 0) continue;
    // the size of each of a count of features: "2×11.1", "4×Ø9.5"
    if (decimal && /\d\s?[xX\u00d7]\s?(?:[\u00d8\u2205\u2300]|R)?\s?$/.test(before)) sure = true;
    // ... and the depth after it, where OCR lost the depth sign: "2×Ø7.5 23.9"
    if (decimal && /\d\s?[xX\u00d7]\s?[\u00d8\u2205\u2300]?\s?\d+\.\d*\s?[TVv]?\s$/.test(before)) sure = true;
    out.push({ start: s, end, value, unit, spaced, kind: kindFromPrefix(before), hasUnit: unit !== null || !!suffix, ...(suffix ? { suffix } : {}), ...(borrowed ? { noLabel: true } : {}), ...(sure ? { sure } : {}) });
  }
  // tolerances: they replace any plain reading of the same digits
  const tols = toleranceTokens(text);
  for (const t of tols) {
    for (let i = out.length - 1; i >= 0; i--) if (out[i].start < t.end && t.start < out[i].end) out.splice(i, 1);
    // without a unit of its own, a tolerance is in the unit of the value it belongs to
    if (t.unit === null) {
      const owner = [...out].reverse().find((c) => !c.tolerance && c.end <= t.start);
      if (owner?.unit) t.unit = owner.unit;
    }
    out.push(t);
  }
  out.sort((a, b) => a.start - b.start);
  // "100x50mm": the first value of a size takes the unit of the second.
  for (let i = out.length - 2; i >= 0; i--) {
    const a = out[i];
    const b = out[i + 1];
    if (!a.hasUnit && b.hasUnit && /^\s?[xX\u00d7]\s?$/.test(text.slice(a.end, b.start))) {
      a.unit = b.unit;
      a.hasUnit = true;
      a.noLabel = true;
    }
  }
  return out;
}

const TNUM = '(\\d+(?:\\.\\d+)?|\\.\\d+)';
const TUNIT = '(?:\\s?(mm|cm|in\\b|"|\'\'))?';
/** Two-sided, in brackets: "(-0.05,+0.00)", "(-0.05·+0.00)", "(+0.1/-0.2mm)" (the closing bracket may be missing). */
const TOL_PAIR = new RegExp(`\\(\\s?([+\\-\u2212\u00b1])\\s?${TNUM}${TUNIT}\\s?[,\u00b7;/\\s]\\s?([+\\-\u2212])\\s?${TNUM}${TUNIT}\\s?\\)?`, 'g');
/** Symmetric: "±0.5", "+-6.0", "+/-1.0". */
const TOL_PM = new RegExp(`(\u00b1|\\+\\s?-|\\+\\s?/\\s?-)\\s?${TNUM}${TUNIT}`, 'g');
/** One-sided, right after a value: "50.80-0.02", "Ø76.20-0.100", "R19.1-1.50". */
const TOL_AFTER = new RegExp(`(\\d+(?:\\.\\d+)?)\\s?-\\s?(\\d*\\.\\d+)${TUNIT}`, 'g');
/** A tolerance on a line of its own, stacked next to its value: "+1.50", "-0.10". */
const TOL_ALONE = new RegExp(`^\\s*([+\\-\u2212])\\s?(\\d*\\.\\d+)${TUNIT}\\s*$`);

function tolToken(text: string, at: number, num: string, unitStr: string | undefined): Candidate {
  const start = text.indexOf(num, at);
  let end = start + num.length;
  let unit: LengthUnit | null = null;
  let spaced = false;
  if (unitStr) {
    const u = text.slice(end).match(/^\s?/)![0];
    spaced = u.length > 0;
    end += u.length + unitStr.length;
    unit = UNIT_OF[unitStr === "''" ? '"' : unitStr] ?? null;
  }
  return { start, end, value: parseFloat(num), unit, spaced, kind: 'linear', hasUnit: true, tolerance: true, ...(unitStr ? {} : { noLabel: true }) };
}

/** The tolerances written in a text, as tokens (their signs are left in the text). */
function toleranceTokens(text: string): Candidate[] {
  const out: Candidate[] = [];
  const add = (c: Candidate) => {
    if (c.start >= 0 && !out.some((o) => o.start < c.end && c.start < o.end)) out.push(c);
  };
  let m: RegExpExecArray | null;
  TOL_PAIR.lastIndex = 0;
  while ((m = TOL_PAIR.exec(text))) {
    const a = text.indexOf(m[2], m.index + 1);
    add(tolToken(text, a, m[2], m[3]));
    const b = text.indexOf(m[5], a + m[2].length + (m[3]?.length ?? 0));
    add(tolToken(text, b, m[5], m[6]));
  }
  TOL_PM.lastIndex = 0;
  while ((m = TOL_PM.exec(text))) add(tolToken(text, m.index + m[1].length, m[2], m[3]));
  TOL_AFTER.lastIndex = 0;
  while ((m = TOL_AFTER.exec(text))) {
    // a small number after a dash is a tolerance; a larger one makes a range ("11.28-11.40")
    if (parseFloat(m[2]) < 0.25 * parseFloat(m[1])) add(tolToken(text, m.index + m[1].length, m[2], m[3]));
    TOL_AFTER.lastIndex = m.index + m[1].length;
  }
  const alone = TOL_ALONE.exec(text);
  if (alone) add(tolToken(text, text.indexOf(alone[2]), alone[2], alone[3]));
  return out;
}

/**
 * Words that say the number next to them is a length: "C-Z 57.2" (cold zone),
 * "H-Z 736.6", "920.8 Heat zone #2", "Length 915", "Kapton wire leads 2000".
 */
const LENGTH_LABEL =
  /(?:^|[^A-Za-z])(?:C-?Z|H-?Z|U-?Z|cold\s?zone|hot\s?zone|heat(?:ed|ing)?\s?zone|zone|o\.?a\.?l|length|lg|leads?|riser|spacer|transition|peel\s?off|strip|thickness|thk|width|height|depth|pitch|gap|spacing|offset|insertion|immersion|bend|OD|ID|L\s?=|W\s?=|H\s?=)(?![A-Za-z])/i;

export interface TokenContext {
  /** Text of a real DIMENSION entity: bare numbers are lengths. */
  isDimension?: boolean;
  dimType?: TextEntity['dimType'];
  /** The custom unit's original suffix: values written with it are lengths too. */
  customSuffix?: string;
  /** The drawing says its lengths are in a unit ("Length in mm"): its decimal numbers are lengths. */
  unitNote?: boolean;
  /** The text was read by OCR, where a lone digit is usually a balloon or a count. */
  ocr?: boolean;
}

export function findLengthTokens(text: string, ctx: TokenContext = {}): LengthToken[] {
  if (ctx.isDimension && ctx.dimType === 'angular') return [];
  // Decimal comma in a text that is only a number ("88,9").
  const comma = /^\s*(\d+),(\d+)\s*$/.exec(text);
  if (comma) {
    const s = text.indexOf(comma[1]);
    const kind: DimKind = ctx.dimType === 'radius' || ctx.dimType === 'diameter' ? ctx.dimType : 'linear';
    return [{ start: s, end: s + comma[1].length + 1 + comma[2].length, value: parseFloat(`${comma[1]}.${comma[2]}`), unit: null, spaced: false, kind, comma: true }];
  }
  const cands = scan(text, ctx.customSuffix);
  let leftover = '';
  let pos = 0;
  for (const c of cands) {
    leftover += text.slice(pos, c.start) + ' ';
    pos = c.end;
  }
  leftover += text.slice(pos);
  // tolerance signs and brackets are part of a dimension
  if (cands.some((c) => c.tolerance)) leftover = leftover.replace(/[+\-\u2212\u00b1,\u00b7;/]/g, ' ');
  const standalone = cands.length > 0 && STANDALONE_RE.test(leftover.trim());
  const labelled = LENGTH_LABEL.test(text);
  const accept = (c: Candidate) => {
    if (c.hasUnit || ctx.isDimension || c.sure) return true;
    const decimal = /\./.test(text.slice(c.start, c.end));
    // a lone digit is a count or a balloon ("4", "2"), not a length
    if (ctx.ocr && !ctx.unitNote && !decimal && Number.isInteger(c.value) && c.value < 10 && c.kind === 'linear') return labelled && !standalone;
    if (standalone) return true;
    // "Pitch 12 u": a value with a unit the tool does not know
    if (labelled) return !/^\s[a-z\u00b5]{1,2}(?![A-Za-z])/.test(text.slice(c.end));
    // a drawing that says "Length in mm": its decimal numbers are lengths
    return !!ctx.unitNote && decimal;
  };
  return cands
    .filter(accept)
    .map(({ hasUnit: _h, sure: _s, ...t }) => {
      if (ctx.isDimension && (ctx.dimType === 'radius' || ctx.dimType === 'diameter') && t.kind === 'linear') {
        return { ...t, kind: ctx.dimType };
      }
      return t;
    });
}

/**
 * The values in a text the user boxed. The usual rules come first; when they
 * find nothing (a voltage, an angle, a size code, a unit the tool does not
 * know), every number counts, with the word written after it as its unit:
 * the user pointed at it, so it is converted.
 */
export function manualTokens(text: string, customSuffix?: string): LengthToken[] {
  const toks = findLengthTokens(text, { isDimension: true, customSuffix });
  // A clear dimension in the box (a unit, Ø, R): numbers written onto a word
  // next to it are a count or a grade ("数量：12个", "304不锈钢"), not lengths.
  const strong = toks.filter(isClearDimension);
  if (strong.length) return toks.filter((t) => strong.includes(t) || !/^\s?\p{L}/u.test(text.slice(t.end)));
  if (toks.length) return toks;
  const out: LengthToken[] = [];
  const re = /(\d+(?:[.,]\d+)?|\.\d+)(\s?)([A-Za-z\u00b5\u00b0"'\u2033\u2032%]{1,6})?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const value = parseFloat(m[1].replace(',', '.'));
    if (!Number.isFinite(value) || value === 0) continue;
    const word = m[3] ?? '';
    const unit = word ? knownUnit(word) : null;
    out.push({
      start: m.index,
      end: m.index + m[0].length,
      value,
      unit,
      spaced: !!m[2] && !!word,
      kind: kindFromPrefix(text.slice(0, m.index)),
      ...(m[1].includes(',') ? { comma: true } : {}),
      ...(word && !unit ? { suffix: word } : {}),
    });
    if (!word && m[2]) re.lastIndex -= m[2].length; // the space belongs to what follows
  }
  return out;
}

/** A value that is clearly a dimension: written with a unit, or as a diameter or radius. */
export function isClearDimension(t: LengthToken): boolean {
  return t.unit !== null || t.suffix !== undefined || t.kind !== 'linear';
}

/** How clearly a line of a box holds a dimension: 2 clearly, 1 a number, 0 none. */
export function valueRank(text: string, customSuffix?: string): number {
  const toks = manualTokens(text, customSuffix);
  return toks.some(isClearDimension) ? 2 : toks.length ? 1 : 0;
}

/** True when the text holds nothing but dimension values (it is then re-centred when it grows). */
export function isStandaloneDimension(text: string, dims: { start: number; end: number }[]): boolean {
  if (!dims.length) return false;
  let leftover = '';
  let pos = 0;
  for (const d of [...dims].sort((a, b) => a.start - b.start)) {
    leftover += text.slice(pos, d.start) + ' ';
    pos = d.end;
  }
  leftover += text.slice(pos);
  return STANDALONE_RE.test(leftover.trim());
}

let dimCounter = 0;

/** Finds every convertible length in the model-space text of a drawing. */
/** The drawing says which unit its lengths are in ("Length in mm", "All dimensions in inches"). */
export function hasUnitNote(texts: string[]): boolean {
  return texts.some((t) => UNIT_NOTE_RE.test(t));
}
const UNIT_NOTE_RE = /(?:dimensions?|lengths?|units?|all|sizes?)\b[^\n]{0,20}?\b(?:in|are)\s+(mm|millimet(?:er|re)s?|cm|inch(?:es)?|in\b|feet|ft)/i;

export function detectDimensions(drawing: Drawing, opts: { customSuffix?: string } = {}): Dimension[] {
  const dims: Dimension[] = [];
  const unitNote = hasUnitNote(drawing.entities.filter((e): e is TextEntity => e.kind === 'text').map((t) => t.text));
  const visit = (entities: Entity[]) => {
    for (const e of entities) {
      if (e.kind !== 'text') continue;
      for (const t of findLengthTokens(e.text, { isDimension: e.isDimension, dimType: e.dimType, customSuffix: opts.customSuffix, unitNote, ocr: e.ocr })) {
        dimCounter += 1;
        dims.push({ ...t, id: `d${dimCounter}`, textId: e.id, original: e.text.slice(t.start, t.end) });
      }
    }
  };
  visit(drawing.entities);
  return dims;
}

/** Text that replaces dimension `d` under `settings` (its own overrides applied). */
export function replacementText(d0: Dimension, fullText: string, s0: ConversionSettings, defaultUnit: LengthUnit): string {
  const s = settingsFor(d0, s0);
  const d = effectiveToken(d0);
  const o = d.override ?? {};
  // the sign in front, when the user chose to add it (or keep it while it is replaced with the value)
  const sign = o.diameter === true ? (diameterSignBefore(fullText, d.start)?.sign ?? '\u00d8') : '';
  if (o.text !== undefined) return o.text.startsWith(sign.trim()) ? o.text : sign + o.text;
  let f;
  if (s.target === 'custom') {
    // a value in a box the user drew counts as being in the original unit, whatever it says
    const v = customValue(d, s.custom) ?? (d.manual ? d.value * (parseFactor(s.custom.factor) ?? NaN) : null);
    if (v === null || !Number.isFinite(v)) return fullText.slice(d.start, d.end); // not in the original unit: left as it is
    f = formatCustom(v, s);
  } else f = formatLength(toMm(d.value, d.unit ?? defaultUnit), s);
  let out = sign + (d.comma ? f.number.replace('.', ',') : f.number);
  if (d.noLabel) return out;
  if (f.label) {
    // spaced like the drawing wrote it (a unit chosen in the list is not written there)
    const sep = f.symbol ? '' : d0.unit || d0.suffix ? (d0.spaced ? ' ' : '') : ' ';
    out += sep + f.label;
  }
  // "8mmDia" -> "0.31 in Dia", but "6\"x45°" stays "152.4mmx45°"
  if (/^[A-Za-z]/.test(fullText.slice(d.end)) && !/^[xX]\s?\d/.test(fullText.slice(d.end))) out += ' ';
  return out;
}

/**
 * A value in the custom unit: original value × factor. Values without a unit
 * and values written with the original suffix are in the original unit. When
 * that suffix is a standard unit ("mm"), values in other standard units are
 * converted to it first. Null when the value is in another unit, or the factor
 * is not a number.
 */
export function customValue(d: LengthToken, c: CustomUnit): number | null {
  const factor = parseFactor(c.factor);
  if (factor === null) return null;
  const from = knownUnit(c.from);
  if (d.suffix !== undefined || d.unit === null) return d.value * factor;
  if (from) return (toMm(d.value, d.unit) / MM_PER[from]) * factor;
  return null;
}

/** Whether `d` can be converted with `s` (in custom mode: only values in the original unit). */
export function canConvert(d0: Dimension, s: ConversionSettings): boolean {
  if (d0.override?.text !== undefined) return true;
  // a box the user drew takes precedence over the rules (only a custom factor must be a number)
  if (d0.manual) return s.target !== 'custom' || parseFactor(s.custom.factor) !== null;
  const d = effectiveToken(d0);
  // a value in a unit of the user's own ("12 u") only converts with the custom unit
  if (s.target !== 'custom') return d.suffix === undefined;
  return customValue(d, s.custom) !== null;
}

export function convertDimension(d: Dimension, fullText: string, s: ConversionSettings, defaultUnit: LengthUnit): void {
  d.converted = { text: replacementText(d, fullText, s, defaultUnit), key: `${settingsKey(s)}|${defaultUnit}` };
}

export interface DisplayText {
  text: string;
  /** Range of each dimension in the display text. */
  ranges: Map<string, { start: number; end: number }>;
  changed: boolean;
}

/** Applies the conversions of `dims` (all belonging to one text) to its original string. */
export function displayText(original: string, dims: Dimension[]): DisplayText {
  const sorted = [...dims].sort((a, b) => a.start - b.start);
  const ranges = new Map<string, { start: number; end: number }>();
  let out = '';
  let pos = 0;
  let changed = false;
  for (const d of sorted) {
    const from = d.converted ? Math.max(pos, replaceStart(d, original)) : d.start;
    out += original.slice(pos, from);
    const rep = d.converted ? d.converted.text : original.slice(d.start, d.end);
    if (d.converted) changed = true;
    ranges.set(d.id, { start: out.length, end: out.length + rep.length });
    out += rep;
    pos = d.end;
  }
  out += original.slice(pos);
  return { text: out, ranges, changed };
}

/** Guess the unit unit-less dimensions are written in from notes like "Length in mm". */
export function guessDimensionUnit(texts: string[], fallback: LengthUnit): LengthUnit {
  const votes: Record<LengthUnit, number> = { mm: 0, cm: 0, m: 0, in: 0, ft: 0 };
  for (const t of texts) {
    const note = UNIT_NOTE_RE.exec(t);
    if (note) {
      const u = note[1].toLowerCase();
      const unit: LengthUnit = u.startsWith('mm') || u.startsWith('milli') ? 'mm' : u.startsWith('cm') ? 'cm' : u.startsWith('f') ? 'ft' : 'in';
      votes[unit] += 10;
    }
    for (const tok of findLengthTokens(t)) if (tok.unit) votes[tok.unit] += 1;
  }
  let best: LengthUnit = fallback;
  let max = 0;
  for (const u of Object.keys(votes) as LengthUnit[]) {
    if (votes[u] > max) {
      max = votes[u];
      best = u;
    }
  }
  return best;
}
