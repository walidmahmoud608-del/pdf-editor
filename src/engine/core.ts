// PDF engine built on MuPDF. Runs in a Web Worker in the app, and in Node for tests.
import * as mupdf from "mupdf";
import type { DocFont, DrawOp, ImageItem, PageEdits, PageInfo, Rect, RGB, SourceItem, TextItem } from "./types.ts";
import { hasRemovals } from "./types.ts";

type PDFDocument = mupdf.PDFDocument;

export function openPdf(bytes: Uint8Array): PDFDocument {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf");
  const pdf = doc.asPDF();
  if (!pdf) throw new Error("Not a PDF file");
  if (pdf.needsPassword()) throw new Error("This PDF is password protected");
  return pdf;
}

export function pageInfos(doc: PDFDocument): PageInfo[] {
  const out: PageInfo[] = [];
  for (let i = 0; i < doc.countPages(); i++) {
    const b = doc.loadPage(i).getBounds();
    out.push({ index: i, width: b[2] - b[0], height: b[3] - b[1] });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

/** Renders a page to PNG. With edits, the removals (and optionally the draws) are applied first. */
export function renderPage(
  doc: PDFDocument,
  index: number,
  scale: number,
  edits?: PageEdits,
  withDraws = false,
): Uint8Array {
  let target = doc;
  let pageIndex = index;
  if (edits && (hasRemovals(edits) || (withDraws && edits.draw.length))) {
    target = new mupdf.PDFDocument();
    target.graftPage(0, doc, index);
    pageIndex = 0;
    applyPageEdits(target, 0, withDraws ? edits : { ...edits, draw: [] });
  }
  const page = target.loadPage(pageIndex);
  const pix = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
  return pix.asPNG().slice();
}

/* ------------------------------------------------------------------ */
/* Extraction: style runs of text, and images                          */
/* ------------------------------------------------------------------ */

const RTL = /[֐-ࣿיִ-﷿ﹰ-ﻼ]/;

interface Glyph {
  c: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  ox: number;
  oy: number;
  font: string;
  bold: boolean;
  italic: boolean;
  serif: boolean;
  mono: boolean;
  size: number;
  color: RGB;
}

function cleanFontName(name: string): string {
  return name.replace(/^[A-Z]{6}\+/, "");
}

function toRGB(color: unknown): RGB {
  if (Array.isArray(color)) {
    if (color.length === 3) return [color[0], color[1], color[2]];
    if (color.length === 1) return [color[0], color[0], color[0]];
    if (color.length === 4) {
      const [c, m, y, k] = color as number[];
      return [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];
    }
  }
  if (typeof color === "number") {
    return [((color >> 16) & 255) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255];
  }
  return [0, 0, 0];
}

function sameStyle(a: Glyph, b: Glyph): boolean {
  return (
    a.font === b.font &&
    Math.abs(a.size - b.size) < 0.3 &&
    Math.abs(a.color[0] - b.color[0]) + Math.abs(a.color[1] - b.color[1]) + Math.abs(a.color[2] - b.color[2]) < 0.06
  );
}

export function extractPage(doc: PDFDocument, index: number): SourceItem[] {
  const page = doc.loadPage(index);
  const st = page.toStructuredText("preserve-images,preserve-whitespace");
  const items: SourceItem[] = [];
  let line: Glyph[] = [];
  let horizontal = true;
  let n = 0;
  let imageCount = 0;
  const nextId = (k: string) => `p${index}-${k}${n++}`;

  const flushRun = (run: Glyph[]) => {
    // trim whitespace at both ends
    let a = 0;
    let b = run.length - 1;
    while (a <= b && /\s/.test(run[a].c)) a++;
    while (b >= a && /\s/.test(run[b].c)) b--;
    if (a > b) return;
    const g = run.slice(a, b + 1);
    const ink = g.filter((x) => !/\s/.test(x.c));
    const styleOf = ink[0] ?? g[0];
    const text = g.map((x) => x.c).join("");
    const rtl = RTL.test(text);
    // Most common size in the run.
    const sizes = new Map<number, number>();
    for (const x of ink) sizes.set(Math.round(x.size * 10) / 10, (sizes.get(Math.round(x.size * 10) / 10) ?? 0) + 1);
    const size = [...sizes.entries()].sort((p, q) => q[1] - p[1])[0]?.[0] ?? styleOf.size;
    const x0 = Math.min(...g.map((x) => x.x0));
    const x1 = Math.max(...g.map((x) => x.x1));
    const y0 = Math.min(...g.map((x) => x.y0));
    const y1 = Math.max(...g.map((x) => x.y1));
    const item: TextItem = {
      kind: "text",
      id: nextId("t"),
      page: index,
      bbox: [x0, y0, x1, y1],
      text: rtl ? visualToLogical(g) : text,
      x: x0,
      baseline: styleOf.oy,
      size,
      color: styleOf.color,
      fontName: styleOf.font,
      family: styleOf.mono ? "mono" : styleOf.serif ? "serif" : "sans",
      bold: styleOf.bold,
      italic: styleOf.italic,
      rtl,
      anchor: rtl ? "right" : "left",
    };
    items.push(item);
  };

  const flushLine = () => {
    if (!line.length || !horizontal) {
      line = [];
      return;
    }
    // A ligature (e.g. Arabic lam-alef) is one glyph followed by zero-width
    // characters: keep them attached, in content order.
    const isZero = (g: Glyph) => g.x1 - g.x0 < 0.01 && !/\s/.test(g.c);
    const merged: Glyph[] = line.filter((g) => !isZero(g)).map((g) => ({ ...g }));
    for (const z of line.filter(isZero)) {
      // attach to the glyph whose edge it sits on (the end of the glyph in its direction)
      let best: Glyph | null = null;
      let dist = 0.5;
      for (const g of merged) {
        // prefer the glyph that ends where the zero-width character sits
        const d = Math.min(Math.abs(g.x1 - z.x0), Math.abs(g.x0 - z.x0) + 0.25);
        if (d < dist) {
          dist = d;
          best = g;
        }
      }
      if (best) best.c += z.c;
      else merged.push({ ...z });
    }
    // Keep visual order left-to-right so gaps can be measured.
    const glyphs = merged.sort((p, q) => p.x0 - q.x0);
    let run: Glyph[] = [];
    let lastInk: Glyph | null = null;
    for (const g of glyphs) {
      const isSpace = /\s/.test(g.c);
      if (!isSpace && lastInk) {
        const gap = g.x0 - lastInk.x1;
        const styleBreak = !sameStyle(lastInk, g) && !(RTL.test(g.c) || RTL.test(lastInk.c));
        // A wide gap means separate columns (a table cell, a price column).
        if (styleBreak || gap > Math.max(lastInk.size, g.size) * 1.6) {
          flushRun(run);
          run = [];
        }
      }
      run.push(g);
      if (!isSpace) lastInk = g;
    }
    flushRun(run);
    line = [];
  };

  st.walk({
    onImageBlock(bbox, _transform, image) {
      const item: ImageItem = {
        kind: "image",
        id: nextId("i"),
        page: index,
        bbox: [bbox[0], bbox[1], bbox[2], bbox[3]],
        pixelWidth: image.getWidth(),
        pixelHeight: image.getHeight(),
        imageIndex: imageCount++,
      };
      items.push(item);
    },
    beginLine(_bbox, _wmode, dir) {
      line = [];
      horizontal = Math.abs(dir[1]) < 0.01 && dir[0] > 0;
    },
    onChar(c, origin, font, size, quad, color) {
      const xs = [quad[0], quad[2], quad[4], quad[6]];
      const ys = [quad[1], quad[3], quad[5], quad[7]];
      const name = cleanFontName(font.getName());
      line.push({
        c,
        x0: Math.min(...xs),
        x1: Math.max(...xs),
        y0: Math.min(...ys),
        y1: Math.max(...ys),
        ox: origin[0],
        oy: origin[1],
        font: name,
        bold: font.isBold() || /bold|black|heavy|semibold|demi/i.test(name),
        italic: font.isItalic() || /italic|oblique/i.test(name),
        serif: font.isSerif() || /times|serif|georgia|garamond|cambria|book/i.test(name) && !/sans/i.test(name),
        mono: font.isMono() || /courier|mono|consol/i.test(name),
        size,
        color: toRGB(color),
      });
    },
    endLine() {
      flushLine();
    },
  });
  detectAnchors(
    items.filter((i): i is TextItem => i.kind === "text"),
    page.getBounds() as Rect,
  );
  return items;
}

/**
 * Guess which edge of each run is aligned with other text (a right-aligned
 * price column, a centred title), so edits grow in the right direction.
 */
function detectAnchors(texts: TextItem[], bounds: Rect) {
  const tol = 0.8;
  const pageCenter = (bounds[0] + bounds[2]) / 2;
  for (const t of texts) {
    let left = 0;
    let right = 0;
    for (const o of texts) {
      if (o === t) continue;
      if (Math.abs(o.bbox[0] - t.bbox[0]) < tol) left++;
      if (Math.abs(o.bbox[2] - t.bbox[2]) < tol) right++;
    }
    const center = (t.bbox[0] + t.bbox[2]) / 2;
    if (right > left) t.anchor = "right";
    else if (left > right) t.anchor = "left";
    else if (Math.abs(center - pageCenter) < 3 && t.bbox[0] > bounds[0] + 60) t.anchor = "center";
    // otherwise keep the default from the writing direction
  }
}

/** The pixels of one image of a page, as PNG (transparency kept). */
export function imagePng(doc: PDFDocument, index: number, imageIndex: number): Uint8Array {
  const page = doc.loadPage(index);
  const st = page.toStructuredText("preserve-images");
  let found: mupdf.Image | null = null;
  let k = 0;
  st.walk({
    onImageBlock(_b, _t, image) {
      if (k++ === imageIndex) found = image;
    },
  });
  if (!found) throw new Error("Image not found");
  const image = found as mupdf.Image;
  const max = 2400;
  const s = Math.min(1, max / Math.max(image.getWidth(), image.getHeight()));
  const w = Math.max(1, Math.round(image.getWidth() * s));
  const h = Math.max(1, Math.round(image.getHeight() * s));
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], true);
  pix.clear(0);
  const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
  dev.fillImage(image, [w, 0, 0, h, 0, 0], 1);
  dev.close();
  return pix.asPNG().slice();
}

/**
 * PDFs store right-to-left text in many orders. The glyphs are already sorted
 * left-to-right on the page (visual order); reverse them into reading order,
 * keeping runs of digits and Latin letters in their own left-to-right order.
 */
function visualToLogical(glyphsLtr: Glyph[]): string {
  // Each entry is one glyph; a ligature glyph holds several characters already in reading order.
  const clusters = glyphsLtr.map((g) => g.c);
  // Digits (Western and Arabic-Indic) and Latin words read left-to-right even inside Arabic.
  // Neutral punctuation joins such a run only between two of its characters (27.99, 12/2026).
  const strong = (s: string) => /^[0-9A-Za-z٠-٩۰-۹]+$/.test(s);
  const joiner = (s: string) => /^[.,:%\/\-+_ ]$/.test(s);
  const out: string[] = [];
  let i = clusters.length - 1;
  while (i >= 0) {
    if (strong(clusters[i])) {
      let j = i;
      while (j - 1 >= 0 && (strong(clusters[j - 1]) || (joiner(clusters[j - 1]) && j - 2 >= 0 && strong(clusters[j - 2])))) j--;
      out.push(clusters.slice(j, i + 1).join(""));
      i = j - 1;
    } else {
      out.push(clusters[i]);
      i--;
    }
  }
  return out.join("").replace(/\s+/g, " ");
}

/* ------------------------------------------------------------------ */
/* Editing                                                             */
/* ------------------------------------------------------------------ */

function redact(page: mupdf.PDFPage, rects: Rect[], image: number, lineArt: number, text: number) {
  if (!rects.length) return;
  for (const r of rects) {
    const a = page.createAnnotation("Redact");
    a.setRect(r);
  }
  page.applyRedactions(false, image, lineArt, text);
}

function fmt(n: number): string {
  return (Math.round(n * 1000) / 1000).toString();
}

function pdfString(text: string): string {
  return "(" + text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)") + ")";
}

/** Finds the open document a copied region comes from. */
export type DocResolver = (docId: string) => PDFDocument;

/** Applies removals (true removal of the original content) and then draws the new content. */
export function applyPageEdits(doc: PDFDocument, index: number, edits: PageEdits, resolve?: DocResolver): void {
  let page = doc.loadPage(index);
  const P = mupdf.PDFPage;
  // Inset a hair so neighbours that only touch the box survive.
  const inset = (r: Rect): Rect => [r[0] + 0.2, r[1] + 0.2, r[2] - 0.2, r[3] - 0.2];
  redact(page, edits.removeAll.map(inset), P.REDACT_IMAGE_PIXELS, P.REDACT_LINE_ART_REMOVE_IF_COVERED, P.REDACT_TEXT_REMOVE);
  redact(page, edits.removeImages.map(inset), P.REDACT_IMAGE_PIXELS, P.REDACT_LINE_ART_NONE, P.REDACT_TEXT_NONE);
  redact(page, edits.removeText.map(inset), P.REDACT_IMAGE_NONE, P.REDACT_LINE_ART_NONE, P.REDACT_TEXT_REMOVE);
  if (!edits.draw.length) return;
  page = doc.loadPage(index);
  drawOnPage(doc, page, edits.draw, resolve);
}

let resourceCounter = 0;

/** A font file loaded once per export, with the text it can draw checked glyph by glyph. */
class FontCache {
  private loaded = new Map<Uint8Array, mupdf.Font | null>();
  font(name: string, data: Uint8Array): mupdf.Font | null {
    if (!this.loaded.has(data)) {
      try {
        this.loaded.set(data, new mupdf.Font(name, data));
      } catch {
        this.loaded.set(data, null);
      }
    }
    return this.loaded.get(data)!;
  }
}

function covers(font: mupdf.Font, text: string): boolean {
  for (const ch of text) if (font.encodeCharacter(ch) <= 0) return false;
  return true;
}

function drawOnPage(doc: PDFDocument, page: mupdf.PDFPage, ops: DrawOp[], resolve?: DocResolver) {
  const pageObj = page.getObject();
  let res = pageObj.get("Resources");
  if (res.isNull()) {
    const inherited = pageObj.getInheritable("Resources");
    res = inherited.isNull() ? doc.newDictionary() : inherited;
    pageObj.put("Resources", res);
  }
  const sub = (key: string) => {
    let d = res.get(key);
    if (d.isNull()) {
      d = doc.newDictionary();
      res.put(key, d);
      d = res.get(key);
    }
    return d;
  };
  const tag = `PE${Date.now().toString(36)}${resourceCounter++}`;
  let k = 0;
  const fontIds = new Map<unknown, string>();
  const fontCache = new FontCache();
  const fontRes = (key: unknown, make: () => mupdf.Font) => {
    let id = fontIds.get(key);
    if (!id) {
      id = `${tag}F${k++}`;
      sub("Font").put(id, doc.addSimpleFont(make(), "Latin"));
      fontIds.set(key, id);
    }
    return id;
  };
  const alphaRes = (opacity: number, blend?: string) => {
    const id = `${tag}G${k++}`;
    const gs: Record<string, unknown> = { Type: "ExtGState", ca: opacity, CA: opacity };
    if (blend) gs.BM = doc.newName(blend);
    sub("ExtGState").put(id, doc.addObject(gs));
    return id;
  };
  const imageRes = (data: Uint8Array) => {
    const id = `${tag}I${k++}`;
    sub("XObject").put(id, doc.addImage(new mupdf.Image(data)));
    return id;
  };
  const placeImage = (rect: Rect, id: string) => {
    const [x0, y0, x1, y1] = rect;
    return [`${fmt(x1 - x0)} 0 0 ${fmt(-(y1 - y0))} ${fmt(x0)} ${fmt(y1)} cm`, `/${id} Do`];
  };

  const inv = mupdf.Matrix.invert(page.getTransform());
  const out: string[] = ["Q", "q", inv.map(fmt).join(" ") + " cm"];
  for (const op of ops) {
    out.push("q");
    const blend = op.type === "fill" ? op.blend : undefined;
    if ((op.opacity !== undefined && op.opacity < 1) || blend) out.push(`/${alphaRes(op.opacity ?? 1, blend)} gs`);
    if (op.type === "fill") {
      const [x0, y0, x1, y1] = op.rect;
      out.push(`${op.color.map(fmt).join(" ")} rg`, `${fmt(x0)} ${fmt(y0)} ${fmt(x1 - x0)} ${fmt(y1 - y0)} re f`);
    } else if (op.type === "text") {
      const all = op.lines.map((l) => l.text).join("");
      let id: string | null = null;
      if ("base14" in op.font) {
        const name = op.font.base14;
        id = fontRes(name, () => new mupdf.Font(name));
      } else {
        const { name, files } = op.font;
        for (const data of files) {
          const f = fontCache.font(name, data);
          if (f && covers(f, all)) {
            id = fontRes(data, () => f);
            break;
          }
        }
      }
      if (id) {
        out.push("BT", `/${id} ${fmt(op.size)} Tf`, `${op.color.map(fmt).join(" ")} rg`);
        for (const l of op.lines) {
          if (!l.text) continue;
          out.push(`1 0 0 -1 ${fmt(l.x)} ${fmt(l.baseline)} Tm`, `${pdfString(l.text)} Tj`);
        }
        out.push("ET");
      } else if (op.fallback) {
        out.push(...placeImage(op.fallback.rect, imageRes(op.fallback.data)));
      }
    } else if (op.type === "image") {
      out.push(...placeImage(op.rect, imageRes(op.data)));
    } else if (op.type === "region") {
      if (!resolve) throw new Error("Copied area needs its source document");
      const id = `${tag}R${k++}`;
      const { xobj, matrix } = regionXObject(doc, resolve(op.srcDoc), op.srcPage, op.srcRect, op.rect);
      sub("XObject").put(id, xobj);
      const [x0, y0, x1, y1] = op.rect;
      // Clip to the box: the form's BBox clips too, this keeps rounding from bleeding.
      out.push(`${fmt(x0)} ${fmt(y0)} ${fmt(x1 - x0)} ${fmt(y1 - y0)} re W n`, matrix.map(fmt).join(" ") + " cm", `/${id} Do`);
    }
    out.push("Q");
  }
  out.push("Q");

  // Wrap the existing content in q/Q so its graphics state can't leak into ours.
  const before = doc.addStream("q\n", {});
  const after = doc.addStream(out.join("\n") + "\n", {});
  const contents = pageObj.get("Contents");
  const arr = doc.newArray();
  arr.push(before);
  if (contents.isArray()) contents.forEach((c) => arr.push(c));
  else if (!contents.isNull()) arr.push(contents);
  arr.push(after);
  pageObj.put("Contents", arr);
}

/**
 * Turns a rectangle of a source page into a Form XObject of `doc` (vector content kept),
 * with the matrix that places it on `rect` (both rects in top-left page space).
 */
function regionXObject(doc: PDFDocument, source: PDFDocument, srcPage: number, srcRect: Rect, rect: Rect) {
  // Work on a copy of the page with everything outside the area truly removed:
  // clipping alone would carry the whole page (hidden, but extractable) into the target.
  const src = new mupdf.PDFDocument();
  src.graftPage(-1, source, srcPage);
  srcPage = 0;
  {
    const tp = src.loadPage(0);
    const [bx0, by0, bx1, by1] = tp.getBounds();
    const m = 0.5;
    const [ax0, ay0, ax1, ay1] = [srcRect[0] - m, srcRect[1] - m, srcRect[2] + m, srcRect[3] + m];
    const outside: Rect[] = [
      [bx0 - 1, by0 - 1, bx1 + 1, ay0],
      [bx0 - 1, ay1, bx1 + 1, by1 + 1],
      [bx0 - 1, ay0, ax0, ay1],
      [ax1, ay0, bx1 + 1, ay1],
    ].filter((r) => r[2] > r[0] && r[3] > r[1]) as Rect[];
    const P = mupdf.PDFPage;
    redact(tp, outside, P.REDACT_IMAGE_PIXELS, P.REDACT_LINE_ART_REMOVE_IF_COVERED, P.REDACT_TEXT_REMOVE);
  }
  const sp = src.loadPage(srcPage);
  const spObj = sp.getObject();
  const srcCtm = sp.getTransform();
  const pdfBox = mupdf.Rect.transform(srcRect, mupdf.Matrix.invert(srcCtm));
  const resources = doc.newGraftMap().graftObject(spObj.getInheritable("Resources"));
  const parts: Uint8Array[] = [];
  const add = (s: mupdf.PDFObject) => {
    parts.push(s.readStream().asUint8Array().slice(), new Uint8Array([10]));
  };
  const contents = spObj.get("Contents");
  if (contents.isArray()) contents.forEach((c) => add(c));
  else if (!contents.isNull()) add(contents);
  const buf = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    buf.set(p, o);
    o += p.length;
  }
  const xobj = doc.addStream(buf, {
    Type: "XObject",
    Subtype: "Form",
    BBox: [pdfBox[0], pdfBox[1], pdfBox[2], pdfBox[3]],
    Resources: resources,
  });
  const sx = (rect[2] - rect[0]) / Math.max(0.01, srcRect[2] - srcRect[0]);
  const sy = (rect[3] - rect[1]) / Math.max(0.01, srcRect[3] - srcRect[1]);
  const C = mupdf.Matrix.concat;
  const matrix = C(C(srcCtm, mupdf.Matrix.translate(-srcRect[0], -srcRect[1])), C(mupdf.Matrix.scale(sx, sy), mupdf.Matrix.translate(rect[0], rect[1])));
  return { xobj, matrix };
}

/** Produces the edited PDF from the original bytes and the edits of every page. */
export function exportPdf(original: Uint8Array, edits: PageEdits[], resolve?: DocResolver): Uint8Array {
  const doc = openPdf(original);
  for (const e of edits) applyPageEdits(doc, e.page, e, resolve);
  const buf = doc.saveToBuffer("garbage=compact,compress=yes,compress-images=yes,compress-fonts=yes");
  return buf.asUint8Array().slice();
}

/* ------------------------------------------------------------------ */
/* Fonts and copied areas                                              */
/* ------------------------------------------------------------------ */

const STANDARD_14 = /^(Helvetica|Times|Courier|Symbol|ZapfDingbats)/;

/**
 * Every font of a PDF, with the files of its embedded subsets. Reads a separate
 * copy of the file: walking every object of the editing copy upsets a later save.
 */
export function listFonts(bytes: Uint8Array): DocFont[] {
  const doc = openPdf(bytes);
  const byName = new Map<string, DocFont>();
  for (let i = 1; i < doc.countObjects(); i++) {
    let o: mupdf.PDFObject;
    try {
      o = doc.newIndirect(i).resolve();
    } catch {
      continue;
    }
    if (!o.isDictionary() || o.get("Type").asName() !== "Font") continue;
    const subtype = o.get("Subtype").asName();
    if (subtype === "CIDFontType0" || subtype === "CIDFontType2" || subtype === "Type3") continue;
    const base = o.get("BaseFont");
    if (!base.isName()) continue;
    const name = cleanFontName(base.asName());
    let fd = o.get("FontDescriptor");
    if (subtype === "Type0") fd = o.get("DescendantFonts").get(0).get("FontDescriptor");
    let file: Uint8Array | null = null;
    if (!fd.isNull()) {
      for (const key of ["FontFile2", "FontFile3", "FontFile"]) {
        const s = fd.get(key);
        if (s.isStream()) {
          try {
            file = s.readStream().asUint8Array().slice();
          } catch {
            /* unreadable font stream */
          }
          break;
        }
      }
    }
    const entry = byName.get(name) ?? { name, files: [], embedded: false };
    if (file && !entry.files.some((f) => f.length === file!.length)) {
      entry.files.push(file);
      entry.embedded = true;
    }
    if (file || STANDARD_14.test(name) || !byName.has(name)) byName.set(name, entry);
  }
  // Largest subset first: it most likely has the most glyphs.
  for (const f of byName.values()) f.files.sort((a, b) => b.length - a.length);
  return [...byName.values()];
}

/** Renders a rectangle of a page to a transparent PNG at `scale` pixels per point. */
export function renderRegion(doc: PDFDocument, index: number, rect: Rect, scale: number): Uint8Array {
  const page = doc.loadPage(index);
  const w = Math.max(1, Math.round((rect[2] - rect[0]) * scale));
  const h = Math.max(1, Math.round((rect[3] - rect[1]) * scale));
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], true);
  pix.clear(0);
  const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
  page.run(dev, mupdf.Matrix.concat(mupdf.Matrix.translate(-rect[0], -rect[1]), mupdf.Matrix.scale(scale, scale)));
  dev.close();
  return pix.asPNG().slice();
}
