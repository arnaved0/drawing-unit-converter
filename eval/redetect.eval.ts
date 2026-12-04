// Re-runs detection and conversion on the text lines an earlier run read,
// without reading the drawings again: a quick loop for changes to the rules.
// EVAL_IN: folder of run.eval.ts outputs; EVAL_OUT: where to write.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { canConvert, convertDimension, detectDimensions } from '../src/dimensions';
import { normaliseOcrText } from '../src/ocr/preprocess';
import type { Drawing, TextEntity } from '../src/model';
import { DEFAULT_SETTINGS, type ConversionSettings } from '../src/units';

it('re-detects', () => {
  const inDir = process.env.EVAL_IN!;
  const out = process.env.EVAL_OUT!;
  mkdirSync(out, { recursive: true });
  const settings: ConversionSettings = { ...DEFAULT_SETTINGS, target: 'in', decimals: 3 };
  for (const f of readdirSync(inDir).filter((x) => x.endsWith('.json'))) {
    const r = JSON.parse(readFileSync(`${inDir}/${f}`, 'utf8'));
    const entities: TextEntity[] = r.lines.map((l: { text: string; ocr: boolean; h: number }, k: number) => {
      // OCR lines get today's clean-up again (it only tidies numbers, so running it twice is safe)
      const text = l.ocr ? (normaliseOcrText(l.text) ?? l.text) : l.text;
      return { kind: 'text', id: `t${k}`, text, ocr: l.ocr, fontSize: l.h, style: { layer: '0', color: '#000' }, pos: { x: 0, y: 0 }, rotation: 0, width: 1, widthExact: false, align: 'left' } as TextEntity;
    });
    const d = { name: f, source: 'pdf', entities, blocks: {}, bounds: { minX: 0, minY: 0, maxX: 1, maxY: 1 }, geometryUnit: 'mm', detectedDimensionUnit: r.unit, stats: {}, warnings: [] } as unknown as Drawing;
    const byId = new Map(entities.map((t) => [t.id, t]));
    const dims = detectDimensions(d).map((x) => {
      const t = byId.get(x.textId)!;
      if (canConvert(x, settings)) convertDimension(x, t.text, settings, r.unit);
      return { text: t.text, token: x.original, value: x.value, unit: x.unit, kind: x.kind, converted: x.converted?.text ?? null, ocr: !!t.ocr };
    });
    writeFileSync(`${out}/${f}`, JSON.stringify({ ...r, dims, lines: entities.map((t) => ({ text: t.text, ocr: !!t.ocr, h: t.fontSize })) }));
  }
});
