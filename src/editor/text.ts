// Text layout and drawing with the browser's own text engine, so the editor,
// the preview and the saved file all place every line in the same spot.
import type { FontFamily, Rect } from "../engine/types.ts";
import type { TextObj } from "./model.ts";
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

export function cssFont(o: Pick<TextObj, "bold" | "italic" | "family" | "font">, px: number): string {
  return `${o.italic ? "italic " : ""}${o.bold ? "700" : "400"} ${px}px ${cssFamilies(o.font, FAMILY_CSS[o.family])}`;
}

let measureCtx: OffscreenCanvasRenderingContext2D | null = null;
function ctx(): OffscreenCanvasRenderingContext2D {
  if (!measureCtx) measureCtx = new OffscreenCanvas(8, 8).getContext("2d")!;
  return measureCtx;
}

export interface TextLayout {
  lines: { text: string; left: number; baseline: number; width: number; rtl: boolean }[];
  bbox: Rect;
  ascent: number;
  descent: number;
}

const cache = new Map<string, TextLayout>();

export function layoutText(o: TextObj): TextLayout {
  const key = [o.text, o.x, o.baseline, o.anchor, o.size, o.family, o.font, o.bold, o.italic, o.lineHeight, fontsVersion()].join("|");
  const hit = cache.get(key);
  if (hit) return hit;
  const c = ctx();
  // Measure at a large size for precision, then scale down.
  const M = 100;
  c.font = cssFont(o, M);
  const k = o.size / M;
  const probe = c.measureText("Hgجy");
  const ascent = (probe.fontBoundingBoxAscent ?? M * 0.9) * k;
  const descent = (probe.fontBoundingBoxDescent ?? M * 0.25) * k;
  const step = o.size * o.lineHeight;
  const lines = o.text.split("\n").map((text, i) => {
    const rtl = isRtlLine(text);
    c.direction = rtl ? "rtl" : "ltr";
    const width = c.measureText(text).width * k;
    const left = o.anchor === "left" ? o.x : o.anchor === "right" ? o.x - width : o.x - width / 2;
    return { text, left, baseline: o.baseline + i * step, width, rtl };
  });
  const x0 = Math.min(...lines.map((l) => l.left));
  const x1 = Math.max(...lines.map((l) => l.left + Math.max(l.width, o.size * 0.3)));
  const layout: TextLayout = {
    lines,
    bbox: [x0, o.baseline - ascent, x1, lines[lines.length - 1].baseline + descent],
    ascent,
    descent,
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
  c.font = cssFont(o, o.size * scale);
  c.fillStyle = `rgb(${o.color.map((v) => Math.round(v * 255)).join(",")})`;
  c.textBaseline = "alphabetic";
  c.textAlign = "left";
  for (const l of layout.lines) {
    c.direction = l.rtl ? "rtl" : "ltr";
    // With direction rtl, textAlign "left" still puts the left edge at x.
    c.fillText(l.text, (l.left - ox) * scale, (l.baseline - oy) * scale);
  }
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
