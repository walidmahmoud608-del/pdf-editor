// Text layout and drawing with the browser's own text engine, so the editor,
// the preview and the saved file all place every line in the same spot.
import type { FontFamily, Rect } from "../engine/types.ts";
import type { TextObj, TextStyle } from "./model.ts";
import { baseStyle, charStyles, styleKey } from "./rich.ts";
import { cssFamilies, fontsVersion } from "./fonts.ts";

const RTL = /[֐-ࣿיִ-﷿ﹰ-ﻼ]/;
export const hasRtl = (s: string) => RTL.test(s);

/** Paragraph direction like dir="auto": decided by the first strong (letter) character. */
export function isRtlLine(s: string): boolean {
  const m = s.match(/[A-Za-zÀ-ɏͰ-ϿЀ-ӿ]|[֐-ࣿיִ-﷿ﹰ-ﻼ]/);
  return !!m && RTL.test(m[0]);
}

export const FAMILY_CSS: Record<FontFamily, string> = {
  // Arial / Times New Roman / Courier New share the metrics of the PDF
  // built-in Helvetica / Times / Courier, so measured widths match the export.
  sans: 'Arial, Helvetica, "Segoe UI", Tahoma, sans-serif',
  serif: '"Times New Roman", Times, serif',
  mono: '"Courier New", Courier, monospace',
};

export function cssFont(o: Pick<TextStyle, "bold" | "italic" | "family" | "font">, px: number): string {
  return `${o.italic ? "italic " : ""}${o.bold ? "700" : "400"} ${px}px ${cssFamilies(o.font, FAMILY_CSS[o.family])}`;
}

let measureCtx: OffscreenCanvasRenderingContext2D | null = null;
function ctx(): OffscreenCanvasRenderingContext2D {
  if (!measureCtx) measureCtx = new OffscreenCanvas(8, 8).getContext("2d")!;
  return measureCtx;
}

/** A piece of a line in one style; x is its offset from the line's left edge (visual order). */
export interface TextSeg {
  text: string;
  /** Index of its first character in the whole text. */
  start: number;
  x: number;
  width: number;
  style: TextStyle;
}

export interface TextLine {
  text: string;
  /** Index of the line's first character in the whole text. */
  start: number;
  left: number;
  baseline: number;
  width: number;
  rtl: boolean;
  segs: TextSeg[];
  ascent: number;
  descent: number;
}

export interface TextLayout {
  lines: TextLine[];
  bbox: Rect;
  /** Of the first line. */
  ascent: number;
  /** Of the last line. */
  descent: number;
}

// Measure at a large size for precision, then scale down.
const M = 100;
const metricCache = new Map<string, { ascent: number; descent: number }>();
function fontMetrics(st: TextStyle) {
  const font = cssFont(st, M);
  let m = metricCache.get(font);
  if (!m) {
    const c = ctx();
    c.font = font;
    const probe = c.measureText("Hgجy");
    m = { ascent: (probe.fontBoundingBoxAscent ?? M * 0.9) / M, descent: (probe.fontBoundingBoxDescent ?? M * 0.25) / M };
    metricCache.set(font, m);
  }
  return { ascent: m.ascent * st.size, descent: m.descent * st.size };
}

function measure(text: string, st: TextStyle, rtl: boolean): number {
  const c = ctx();
  c.font = cssFont(st, M);
  c.direction = rtl ? "rtl" : "ltr";
  return (c.measureText(text).width * st.size) / M;
}

const cache = new Map<string, TextLayout>();

export function layoutText(o: TextObj): TextLayout {
  const key = [o.text, o.x, o.baseline, o.anchor, styleKey(baseStyle(o)), JSON.stringify(o.spans ?? []), o.lineHeight, fontsVersion()].join("|");
  const hit = cache.get(key);
  if (hit) return hit;
  const styles = charStyles(o);
  const base = baseStyle(o);
  const lines: TextLine[] = [];
  let start = 0;
  let baseline = o.baseline;
  for (const [i, text] of o.text.split("\n").entries()) {
    const rtl = isRtlLine(text);
    // Pieces of one style, in reading order.
    const segs: TextSeg[] = [];
    for (let j = 0; j < text.length; ) {
      const k = styleKey(styles[start + j]);
      let e = j + 1;
      while (e < text.length && styleKey(styles[start + e]) === k) e++;
      const st = styles[start + j];
      segs.push({ text: text.slice(j, e), start: start + j, x: 0, width: measure(text.slice(j, e), st, rtl), style: st });
      j = e;
    }
    // Visual order: right-to-left lines run from the right.
    let x = 0;
    for (const sg of rtl ? [...segs].reverse() : segs) {
      sg.x = x;
      x += sg.width;
    }
    // An empty line takes the style of the character before it.
    const lineStyles = segs.length ? segs.map((sg) => sg.style) : [styles[start - 1] ?? base];
    const size = Math.max(...lineStyles.map((st) => st.size));
    const ascent = Math.max(...lineStyles.map((st) => fontMetrics(st).ascent));
    const descent = Math.max(...lineStyles.map((st) => fontMetrics(st).descent));
    if (i > 0) baseline += size * o.lineHeight;
    const width = x;
    const left = o.anchor === "left" ? o.x : o.anchor === "right" ? o.x - width : o.x - width / 2;
    lines.push({ text, start, left, baseline, width, rtl, segs, ascent, descent });
    start += text.length + 1;
  }
  const x0 = Math.min(...lines.map((l) => l.left));
  const x1 = Math.max(...lines.map((l) => l.left + Math.max(l.width, o.size * 0.3)));
  const first = lines[0];
  const last = lines[lines.length - 1];
  const layout: TextLayout = {
    lines,
    bbox: [x0, first.baseline - first.ascent, x1, last.baseline + last.descent],
    ascent: first.ascent,
    descent: last.descent,
  };
  if (cache.size > 2000) cache.clear();
  cache.set(key, layout);
  return layout;
}

/** Draws the text onto a 2D context whose origin is at page point (ox, oy), at `scale` pixels per point. */
export function drawText(
  c: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  o: TextObj,
  scale: number,
  ox: number,
  oy: number,
) {
  const layout = layoutText(o);
  c.textBaseline = "alphabetic";
  c.textAlign = "left";
  for (const l of layout.lines) {
    c.direction = l.rtl ? "rtl" : "ltr";
    for (const sg of l.segs) {
      c.font = cssFont(sg.style, sg.style.size * scale);
      c.fillStyle = `rgb(${sg.style.color.map((v) => Math.round(v * 255)).join(",")})`;
      // With direction rtl, textAlign "left" still puts the left edge at x.
      c.fillText(sg.text, (l.left + sg.x - ox) * scale, (l.baseline - oy) * scale);
    }
  }
}

/** Boxes covering the characters start..end, for showing a selected part of a text. */
export function rangeRects(o: TextObj, start: number, end: number): Rect[] {
  const rects: Rect[] = [];
  for (const l of layoutText(o).lines) {
    const top = l.baseline - l.ascent;
    const bottom = l.baseline + l.descent;
    for (const sg of l.segs) {
      const a = Math.max(start, sg.start);
      const b = Math.min(end, sg.start + sg.text.length);
      if (a >= b) continue;
      if (l.rtl) {
        // Right-to-left: measure from the piece's right edge.
        const before = measure(sg.text.slice(0, a - sg.start), sg.style, true);
        const upto = measure(sg.text.slice(0, b - sg.start), sg.style, true);
        const right = l.left + sg.x + sg.width;
        rects.push([right - upto, top, right - before, bottom]);
      } else {
        const x0 = l.left + sg.x + measure(sg.text.slice(0, a - sg.start), sg.style, false);
        const x1 = l.left + sg.x + measure(sg.text.slice(0, b - sg.start), sg.style, false);
        rects.push([x0, top, x1, bottom]);
      }
    }
  }
  return rects;
}

/** Renders the text to a transparent PNG at `scale` pixels per point (5 ≈ 360 dpi). */
export async function rasterizeText(o: TextObj, scale: number): Promise<{ rect: Rect; png: Uint8Array }> {
  const { bbox } = layoutText(o);
  const pad = o.size * 0.15;
  const rect: Rect = [bbox[0] - pad, bbox[1] - pad, bbox[2] + pad, bbox[3] + pad];
  const w = Math.ceil((rect[2] - rect[0]) * scale);
  const h = Math.ceil((rect[3] - rect[1]) * scale);
  const canvas = new OffscreenCanvas(Math.max(1, w), Math.max(1, h));
  const c = canvas.getContext("2d")!;
  drawText(c, o, scale, rect[0], rect[1]);
  const blob = await canvas.convertToBlob({ type: "image/png" });
  // Use the exact pixel size so the image is not stretched.
  rect[2] = rect[0] + w / scale;
  rect[3] = rect[1] + h / scale;
  return { rect, png: new Uint8Array(await blob.arrayBuffer()) };
}
