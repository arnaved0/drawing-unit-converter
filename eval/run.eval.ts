// Runs drawings through the converter's own pipeline, as the app does when
// you open a file and press Convert all: Scan & OCR, import, find the
// dimensions, convert them. Writes what was read and converted, one JSON file
// per drawing, for eval/score.py to compare with the conversions made by hand.
//
//   EVAL_PAIRS=pairs.json EVAL_OUT=eval/out npx vitest --run --config eval/vitest.config.ts
//
// pairs.json: [{ "orig": "/path/drawing.pdf", ... }]. Drawings are never copied
// into the repository; eval/out/ is ignored by git.

import { it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createCanvas } from '@napi-rs/canvas';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { fileURLToPath } from 'node:url';
import { runOcr } from '../src/ocr/engine';
import { preprocessPage } from '../src/ocr/preprocess';
import { lineColor } from '../src/ocr/color';
import { canConvert, convertDimension, detectDimensions } from '../src/dimensions';
import { importDxf } from '../src/importers/dxf';
import { importDwg } from '../src/importers/dwg';
import type { Drawing, TextEntity } from '../src/model';
import { DEFAULT_SETTINGS, type ConversionSettings, type LengthUnit } from '../src/units';
import { importBytes, loadModels, nodeRenderer } from '../tests/ocr-helpers';

const pdfjsDir = fileURLToPath(new URL('../node_modules/pdfjs-dist/', import.meta.url));
const wasmDir = fileURLToPath(new URL('../node_modules/@mlightcad/libredwg-web/wasm', import.meta.url));
const docParams = { cMapUrl: `${pdfjsDir}cmaps/`, cMapPacked: true, standardFontDataUrl: `${pdfjsDir}standard_fonts/`, useSystemFonts: false };

async function openPdf(bytes: Uint8Array, name: string): Promise<Drawing> {
  const m = await loadModels();
  const task = pdfjs.getDocument({ data: bytes.slice(), ...docParams });
  const doc = await task.promise;
  const page = await doc.getPage(1);
  const res = await preprocessPage(bytes, page as never, 0, {
    createCanvas: (w, h) => createCanvas(w, h) as never,
    recognise: async (img, pxPerMm) => (await runOcr(m, img, { pxPerMm })).map((l) => ({ ...l, rgb: lineColor(img, l) })),
    render: nodeRenderer(),
  });
  await task.destroy();
  return importBytes(res.bytes, name, res.styles, 0);
}

it('runs the drawings', async () => {
  const pairs: { orig: string; folder?: string }[] = JSON.parse(readFileSync(process.env.EVAL_PAIRS!, 'utf8'));
  const out = process.env.EVAL_OUT ?? 'eval/out';
  mkdirSync(out, { recursive: true });
  const from = Number(process.env.EVAL_FROM ?? 0);
  const to = Math.min(pairs.length, from + Number(process.env.EVAL_LIMIT ?? pairs.length));
  const target = (process.env.EVAL_TARGET ?? 'in') as ConversionSettings['target'];
  const settings: ConversionSettings = { ...DEFAULT_SETTINGS, target, decimals: Number(process.env.EVAL_DECIMALS ?? 3) };
  for (let i = from; i < to; i++) {
    const file = `${out}/${i}.json`;
    if (existsSync(file)) continue;
    const p = pairs[i];
    const t0 = Date.now();
    try {
      const bytes = new Uint8Array(readFileSync(p.orig));
      const name = p.orig.split('/').pop()!;
      const ext = name.split('.').pop()!.toLowerCase();
      const d = ext === 'pdf' ? await openPdf(bytes, name) : ext === 'dxf' ? importDxf(bytes, name) : await importDwg(bytes, name, wasmDir);
      const dims = detectDimensions(d);
      const texts = new Map(d.entities.filter((e): e is TextEntity => e.kind === 'text').map((t) => [t.id, t]));
      const unit: LengthUnit = d.detectedDimensionUnit;
      const conv = dims.map((x) => {
        const t = texts.get(x.textId)!;
        const ok = canConvert(x, settings);
        if (ok) convertDimension(x, t.text, settings, unit);
        return { text: t.text, token: x.original, value: x.value, unit: x.unit, kind: x.kind, converted: x.converted?.text ?? null, ocr: !!t.ocr };
      });
      const lines = [...texts.values()].map((t) => ({ text: t.text, ocr: !!t.ocr, h: +t.fontSize.toFixed(2) }));
      writeFileSync(file, JSON.stringify({ i, orig: p.orig, ms: Date.now() - t0, unit, warnings: d.warnings, dims: conv, lines }));
    } catch (err) {
      writeFileSync(file, JSON.stringify({ i, orig: p.orig, ms: Date.now() - t0, error: String((err as Error)?.stack ?? err).slice(0, 500) }));
    }
    console.log(`[eval] ${i + 1}/${to} ${((Date.now() - t0) / 1000).toFixed(1)}s ${p.orig.split('/').pop()}`);
  }
});
