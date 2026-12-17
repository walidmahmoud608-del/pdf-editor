// Web Worker that owns the MuPDF documents (one per open tab), so heavy work never blocks the UI.
import type { PDFDocument } from "mupdf";
import { exportPdf, extractPage, imagePng, listFonts, openPdf, pageInfos, renderPage, renderRegion } from "./core.ts";
import type { PageEdits, Rect } from "./types.ts";

interface Open {
  original: Uint8Array;
  doc: PDFDocument;
}

// Documents stay loaded for the whole session: an area copied from a closed
// tab can still be pasted and saved.
const docs = new Map<string, Open>();

function get(id: string): Open {
  const d = docs.get(id);
  if (!d) throw new Error("This document is not open");
  return d;
}

const api = {
  open(id: string, bytes: Uint8Array) {
    const original = bytes.slice();
    docs.set(id, { original, doc: openPdf(bytes) });
    return pageInfos(get(id).doc);
  },
  fonts(id: string) {
    return listFonts(get(id).original);
  },
  extract(id: string, page: number) {
    return extractPage(get(id).doc, page);
  },
  render(id: string, page: number, scale: number, edits: PageEdits | null) {
    return renderPage(get(id).doc, page, scale, edits ?? undefined);
  },
  region(id: string, page: number, rect: Rect, scale: number) {
    return renderRegion(get(id).doc, page, rect, scale);
  },
  image(id: string, page: number, imageIndex: number) {
    return imagePng(get(id).doc, page, imageIndex);
  },
  export(id: string, edits: PageEdits[]) {
    return exportPdf(get(id).original, edits, (src) => get(src).doc);
  },
};

export type EngineApi = typeof api;

self.onmessage = (ev: MessageEvent<{ id: number; method: keyof EngineApi; args: unknown[] }>) => {
  const { id, method, args } = ev.data;
  try {
    const fn = api[method] as (...a: unknown[]) => unknown;
    const result = fn(...args);
    const transfer = result instanceof Uint8Array ? [result.buffer] : [];
    self.postMessage({ id, result }, { transfer });
  } catch (e) {
    self.postMessage({ id, error: e instanceof Error ? e.message : String(e) });
  }
};
