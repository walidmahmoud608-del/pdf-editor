// The editable objects on top of the PDF, and how they turn into engine edits.
import {
  base14For,
  emptyPageEdits,
  isPlainAscii,
  textRemovalRect,
  type Anchor,
  type FontFamily,
  type ImageItem,
  type PageEdits,
  type Rect,
  type RGB,
  type SourceItem,
  type TextItem,
} from "../engine/types.ts";
import { hasRtl, layoutText, rasterizeText } from "./text.ts";

export interface TextObj {
  kind: "text";
  id: string;
  page: number;
  /** Set when this object stands for a text run of the original PDF (same id). */
  sourceId?: string;
  /** Position of the anchor edge (left, right or centre) and of the first baseline. */
  x: number;
  baseline: number;
  anchor: Anchor;
  text: string;
  size: number;
  color: RGB;
  family: FontFamily;
  bold: boolean;
  italic: boolean;
  opacity: number;
  lineHeight: number;
  deleted?: boolean;
}

export interface ImageObj {
  kind: "image";
  id: string;
  page: number;
  sourceId?: string;
  rect: Rect;
  /** PNG/JPEG bytes. Null for an original image whose pixels were not needed yet. */
  data: Uint8Array | null;
  url: string | null;
  /** Bumped when the picture itself is replaced. */
  version: number;
  opacity: number;
  deleted?: boolean;
}

export interface EraseObj {
  kind: "erase";
  id: string;
  page: number;
  rect: Rect;
  /** Colour painted over the erased area; null leaves it blank (white). */
  fill: RGB | null;
}

export interface ShapeObj {
  kind: "shape";
  id: string;
  page: number;
  rect: Rect;
  fill: RGB;
  opacity: number;
}

export type Obj = TextObj | ImageObj | EraseObj | ShapeObj;

let counter = 0;
export const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(counter++).toString(36)}`;

export function textFromSource(s: TextItem): TextObj {
  const x = s.anchor === "left" ? s.bbox[0] : s.anchor === "right" ? s.bbox[2] : (s.bbox[0] + s.bbox[2]) / 2;
  return {
    kind: "text",
    id: s.id,
    page: s.page,
    sourceId: s.id,
    x,
    baseline: s.baseline,
    anchor: s.anchor,
    text: s.text,
    size: s.size,
    color: s.color,
    family: s.family,
    bold: s.bold,
    italic: s.italic,
    opacity: 1,
    lineHeight: 1.2,
  };
}

export function imageFromSource(s: ImageItem): ImageObj {
  return {
    kind: "image",
    id: s.id,
    page: s.page,
    sourceId: s.id,
    rect: [...s.bbox],
    data: null,
    url: null,
    version: 0,
    opacity: 1,
  };
}

export function fromSource(s: SourceItem): TextObj | ImageObj {
  return s.kind === "text" ? textFromSource(s) : imageFromSource(s);
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.01;
const sameColor = (a: RGB, b: RGB) => near(a[0], b[0]) && near(a[1], b[1]) && near(a[2], b[2]);

/** True when an object differs from the original content it stands for (or is new). */
export function isChanged(o: Obj, sources: Map<string, SourceItem>): boolean {
  if (o.kind === "erase" || o.kind === "shape") return true;
  if (!o.sourceId) return !o.deleted;
  const s = sources.get(o.sourceId);
  if (!s) return true;
  if (o.deleted) return true;
  if (o.kind === "text" && s.kind === "text") {
    const b = textFromSource(s);
    return !(
      o.text === b.text &&
      near(o.x, b.x) &&
      near(o.baseline, b.baseline) &&
      near(o.size, b.size) &&
      sameColor(o.color, b.color) &&
      o.family === b.family &&
      o.bold === b.bold &&
      o.italic === b.italic &&
      o.opacity === 1 &&
      near(o.lineHeight, b.lineHeight)
    );
  }
  if (o.kind === "image" && s.kind === "image") {
    return o.version > 0 || o.opacity !== 1 || o.rect.some((v, i) => !near(v, s.bbox[i]));
  }
  return true;
}

/** Bounding box of an object on the page. */
export function objBounds(o: Obj): Rect {
  if (o.kind === "text") return layoutText(o).bbox;
  return o.rect;
}

/** Only the removals: what the edited preview needs underneath the live objects. */
export function buildRemovals(page: number, objs: Obj[], sources: Map<string, SourceItem>): PageEdits {
  const e = emptyPageEdits(page);
  for (const o of objs) {
    if (o.page !== page) continue;
    if (o.kind === "erase") e.removeAll.push(o.rect);
    else if ((o.kind === "text" || o.kind === "image") && o.sourceId && isChanged(o, sources)) {
      const s = sources.get(o.sourceId);
      if (s?.kind === "text") e.removeText.push(textRemovalRect(s));
      else if (s?.kind === "image") e.removeImages.push(s.bbox);
    }
  }
  return e;
}

/** Removals and new content for one page, ready for export. */
export async function buildPageEdits(
  page: number,
  objs: Obj[],
  sources: Map<string, SourceItem>,
  loadImage: (o: ImageObj) => Promise<Uint8Array>,
): Promise<PageEdits> {
  const e = buildRemovals(page, objs, sources);
  const mine = objs.filter((o) => o.page === page && isChanged(o, sources));
  // Fills for erased areas go first, under everything else.
  for (const o of mine) if (o.kind === "erase" && o.fill) e.draw.push({ type: "fill", rect: o.rect, color: o.fill });
  for (const o of mine) {
    if (o.kind === "shape") e.draw.push({ type: "fill", rect: o.rect, color: o.fill, opacity: o.opacity });
    else if (o.kind === "image" && !o.deleted) {
      const data = o.data ?? (await loadImage(o));
      e.draw.push({ type: "image", rect: o.rect, data: data.slice(), opacity: o.opacity });
    } else if (o.kind === "text" && !o.deleted && o.text.trim()) {
      const layout = layoutText(o);
      if (isPlainAscii(o.text.replace(/\n/g, " ")) && !hasRtl(o.text)) {
        const font = base14For(o.family, o.bold, o.italic);
        for (const line of layout.lines) {
          if (!line.text) continue;
          e.draw.push({
            type: "text",
            x: line.left,
            baseline: line.baseline,
            size: o.size,
            color: o.color,
            font,
            text: line.text,
            opacity: o.opacity,
          });
        }
      } else {
        // Arabic and other scripts: drawn by the browser (correct shaping), embedded at high resolution.
        const r = await rasterizeText(o, 5);
        e.draw.push({ type: "image", rect: r.rect, data: r.png, opacity: o.opacity });
      }
    }
  }
  return e;
}

/** Will this text be saved as real (selectable) text, or as a high-resolution picture? */
export function savesAsVectorText(o: TextObj): boolean {
  return isPlainAscii(o.text.replace(/\n/g, " ")) && !hasRtl(o.text);
}

export function rgbToHex(c: RGB): string {
  return "#" + c.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")).join("");
}

export function hexToRgb(hex: string): RGB {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
