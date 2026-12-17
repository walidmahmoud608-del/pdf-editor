// Web Worker that owns the MuPDF document, so heavy work never blocks the UI.
import type { PDFDocument } from "mupdf";
import { exportPdf, extractPage, imagePng, openPdf, pageInfos, renderPage } from "./core.ts";
import type { PageEdits } from "./types.ts";

let original: Uint8Array | null = null;
let doc: PDFDocument | null = null;

function requireDoc(): PDFDocument {
  if (!doc) throw new Error("No document is open");
  return doc;
}

const api = {
  open(bytes: Uint8Array) {
    original = bytes.slice();
    doc = openPdf(bytes);
    return pageInfos(doc);
  },
  extract(page: number) {
    return extractPage(requireDoc(), page);
  },
  render(page: number, scale: number, edits: PageEdits | null) {
    return renderPage(requireDoc(), page, scale, edits ?? undefined);
  },
  image(page: number, imageIndex: number) {
    return imagePng(requireDoc(), page, imageIndex);
  },
  export(edits: PageEdits[]) {
    if (!original) throw new Error("No document is open");
    return exportPdf(original, edits);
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
