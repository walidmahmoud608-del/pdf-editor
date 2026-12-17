// Shared types between the UI and the PDF engine (worker).
// All coordinates are in PDF points, page space with the origin at the
// top-left corner and y growing downwards (MuPDF "fitz" space).

export type Rect = [x0: number, y0: number, x1: number, y1: number];
export type RGB = [r: number, g: number, b: number]; // 0..1

export type FontFamily = "sans" | "serif" | "mono";

export interface PageInfo {
  index: number;
  width: number;
  height: number;
}

/** A run of text with one style, found in the original PDF. */
export interface TextItem {
  kind: "text";
  id: string;
  page: number;
  bbox: Rect;
  text: string;
  /** x of the first glyph origin and y of the baseline. */
  x: number;
  baseline: number;
  size: number;
  color: RGB;
  fontName: string;
  family: FontFamily;
  bold: boolean;
  italic: boolean;
  rtl: boolean;
  /** Which edge stays put when the text gets longer or shorter. */
  anchor: Anchor;
}

export type Anchor = "left" | "right" | "center";

/** An image drawn on the original page. */
export interface ImageItem {
  kind: "image";
  id: string;
  page: number;
  bbox: Rect;
  pixelWidth: number;
  pixelHeight: number;
  /** Position among the images of the page, used to fetch its pixels. */
  imageIndex: number;
}

export type SourceItem = TextItem | ImageItem;

/** What to take out of one page, and what to draw on it afterwards. */
export interface PageEdits {
  page: number;
  /** Remove text only (an edited or deleted text run). */
  removeText: Rect[];
  /** Remove image pixels only (an edited, moved or deleted image). */
  removeImages: Rect[];
  /** Remove everything: text, image pixels and covered line art. */
  removeAll: Rect[];
  /** Drawn on top, in order. */
  draw: DrawOp[];
}

export type DrawOp =
  | { type: "fill"; rect: Rect; color: RGB; opacity?: number; /** "Multiply" for a highlighter: the text under it stays sharp. */ blend?: "Multiply" }
  | TextOp
  | { type: "image"; rect: Rect; data: Uint8Array; opacity?: number }
  | RegionOp;

/** Real (selectable) text. */
export interface TextOp {
  type: "text";
  /** Left x and baseline y of each line. */
  lines: { x: number; baseline: number; text: string }[];
  size: number;
  color: RGB;
  opacity?: number;
  /**
   * The font: a built-in PDF font, or font files (e.g. the subsets of one font
   * embedded in a PDF) to try in order; the first one that has every glyph wins.
   */
  font: { base14: Base14Font } | { name: string; files: Uint8Array[] };
  /** Drawn instead when none of the font files has every glyph. */
  fallback?: { rect: Rect; data: Uint8Array };
}

/** A rectangle of a page of another (or the same) open PDF, copied as vector content. */
export interface RegionOp {
  type: "region";
  srcDoc: string;
  srcPage: number;
  srcRect: Rect;
  rect: Rect;
  opacity?: number;
}

/** A font embedded in a PDF. One font is often embedded as several subsets. */
export interface DocFont {
  /** Name without the subset tag, e.g. "Arial-BoldMT". */
  name: string;
  /** The font files of its subsets (TrueType, OpenType or CFF). */
  files: Uint8Array[];
  embedded: boolean;
}

export type Base14Font =
  | "Helvetica"
  | "Helvetica-Bold"
  | "Helvetica-Oblique"
  | "Helvetica-BoldOblique"
  | "Times-Roman"
  | "Times-Bold"
  | "Times-Italic"
  | "Times-BoldItalic"
  | "Courier"
  | "Courier-Bold"
  | "Courier-Oblique"
  | "Courier-BoldOblique";

export function base14For(family: FontFamily, bold: boolean, italic: boolean): Base14Font {
  if (family === "serif") {
    if (bold && italic) return "Times-BoldItalic";
    if (bold) return "Times-Bold";
    if (italic) return "Times-Italic";
    return "Times-Roman";
  }
  const base = family === "mono" ? "Courier" : "Helvetica";
  if (bold && italic) return `${base}-BoldOblique` as Base14Font;
  if (bold) return `${base}-Bold` as Base14Font;
  if (italic) return `${base}-Oblique` as Base14Font;
  return base as Base14Font;
}

/** Text the built-in PDF fonts can draw as real, selectable text. */
export function isPlainAscii(text: string): boolean {
  return /^[\x20-\x7e]*$/.test(text);
}

export function emptyPageEdits(page: number): PageEdits {
  return { page, removeText: [], removeImages: [], removeAll: [], draw: [] };
}

/**
 * The band to remove for a text run: tight around its own glyphs, so the lines
 * above and below (whose boxes often overlap this one) are not touched.
 */
export function textRemovalRect(t: Pick<TextItem, "bbox" | "baseline" | "size">): Rect {
  const top = Math.max(t.bbox[1], t.baseline - t.size * 0.62);
  const bottom = Math.min(t.bbox[3], t.baseline - t.size * 0.08);
  return [t.bbox[0] + 0.3, top, t.bbox[2] - 0.3, Math.max(bottom, top + 0.5)];
}

export function hasRemovals(e: PageEdits): boolean {
  return e.removeText.length + e.removeImages.length + e.removeAll.length > 0;
}
