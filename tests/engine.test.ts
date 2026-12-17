// Engine tests (Node 24 runs TypeScript directly): npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { exportPdf, extractPage, imagePng, listFonts, openPdf } from "../src/engine/core.ts";
import { textRemovalRect, type ImageItem, type TextItem } from "../src/engine/types.ts";

const sample = new Uint8Array(fs.readFileSync(new URL("./fixtures/sample.pdf", import.meta.url)));
const texts = (bytes: Uint8Array) =>
  extractPage(openPdf(bytes), 0).filter((i): i is TextItem => i.kind === "text");

test("extracts style runs, alignment and Arabic in reading order", () => {
  const t = texts(sample);
  const byText = (s: string) => t.find((x) => x.text === s);
  assert.ok(byText("Supplier:")?.bold, "bold label is its own run");
  assert.ok(byText("Blue Ocean Trading"), "value after a bold label is its own run");
  assert.equal(byText("$27.99")?.anchor, "right", "price column is right-aligned");
  assert.ok(t.some((x) => x.text === "فاتورة شراء من شركة المحيط الأزرق للتجارة"), "Arabic with lam-alef ligature");
  assert.ok(t.some((x) => x.text === "العنوان: ١٢ شارع النصر، القاهرة"), "Arabic-Indic digits keep their order");
});

test("replacing a line removes the old text for real and keeps its neighbours", () => {
  const price = texts(sample).find((x) => x.text === "$27.99")!;
  const out = exportPdf(sample, [
    {
      page: 0,
      removeText: [textRemovalRect(price)],
      removeImages: [],
      removeAll: [],
      draw: [{ type: "text", lines: [{ x: price.bbox[2] - 30, baseline: price.baseline, text: "$30.00" }], size: price.size, color: [0, 0, 0], font: { base14: "Helvetica" } }],
    },
  ]);
  const after = texts(out).map((x) => x.text);
  assert.ok(!after.includes("$27.99"));
  assert.ok(after.includes("$30.00"));
  for (const keep of ["Owala FreeSip 24oz", "12", "$45.50", "Price"]) assert.ok(after.includes(keep), keep);
});

test("images can be read, moved and erased", () => {
  const doc = openPdf(sample);
  const img = extractPage(doc, 0).find((i): i is ImageItem => i.kind === "image")!;
  const png = imagePng(doc, 0, img.imageIndex);
  assert.equal(String.fromCharCode(...png.slice(1, 4)), "PNG");
  const out = exportPdf(sample, [
    { page: 0, removeText: [], removeImages: [img.bbox], removeAll: [[480, 70, 530, 110]], draw: [{ type: "image", rect: [300, 400, 345, 445], data: png }] },
  ]);
  const items = extractPage(openPdf(out), 0);
  assert.ok(items.some((i) => i.kind === "image" && Math.abs(i.bbox[0] - 300) < 1), "moved image is drawn");
  assert.ok(!items.some((i) => i.kind === "text" && i.text === "SC"), "erased area lost its text");
});

test("lists the fonts embedded in a PDF, with their subsets", () => {
  const fonts = listFonts(sample);
  const arial = fonts.find((f) => f.name === "ArialMT");
  assert.ok(arial, "ArialMT found: " + fonts.map((f) => f.name).join(", "));
  assert.ok(arial.embedded && arial.files.length >= 1);
  assert.ok(fonts.some((f) => f.name === "Arial-BoldMT"));
});

test("new text is written in the PDF's own embedded font, else the fallback picture", () => {
  const fonts = listFonts(sample);
  const arial = fonts.find((f) => f.name === "ArialMT")!;
  const fallback = imagePng(openPdf(sample), 0, 0);
  const out = exportPdf(sample, [
    {
      page: 0,
      removeText: [],
      removeImages: [],
      removeAll: [],
      draw: [
        { type: "text", lines: [{ x: 60, baseline: 760, text: "Blue Ocean 1250" }], size: 18, color: [0, 0, 0], font: { name: arial.name, files: arial.files } },
        // "Q" and "z" are not in the subset: drawn as the fallback picture instead.
        { type: "text", lines: [{ x: 60, baseline: 790, text: "QQ zz" }], size: 18, color: [0, 0, 0], font: { name: arial.name, files: arial.files }, fallback: { rect: [60, 775, 90, 795], data: fallback } },
      ],
    },
  ]);
  const items = extractPage(openPdf(out), 0);
  const line = items.find((i): i is TextItem => i.kind === "text" && i.text.includes("Blue Ocean 1250"));
  assert.ok(line, "new text found");
  assert.equal(line.fontName, "ArialMT");
  // Either the subset happened to have the letters (real text) or the picture was used.
  const asText = items.some((i) => i.kind === "text" && i.text.includes("QQ zz"));
  const images = (pdf: Uint8Array) => extractPage(openPdf(pdf), 0).filter((i) => i.kind === "image").length;
  assert.ok(asText || images(out) > images(sample));
});

test("an area of one PDF is copied into another as vector content", () => {
  const target = openPdf(sample);
  const before = extractPage(target, 0).filter((i) => i.kind === "text").length;
  const src = openPdf(sample);
  const logo = extractPage(src, 0).find((i): i is TextItem => i.kind === "text" && i.text === "SC");
  const area: [number, number, number, number] = logo
    ? [logo.bbox[0] - 4, logo.bbox[1] - 4, logo.bbox[2] + 4, logo.bbox[3] + 4]
    : [480, 70, 530, 112];
  const out = exportPdf(
    sample,
    [{ page: 0, removeText: [], removeImages: [], removeAll: [], draw: [{ type: "region", srcDoc: "a", srcPage: 0, srcRect: area, rect: [100, 700, 100 + (area[2] - area[0]) * 2, 700 + (area[3] - area[1]) * 2] }] }],
    () => src,
  );
  const after = extractPage(openPdf(out), 0).filter((i): i is TextItem => i.kind === "text");
  assert.ok(after.length > before, "copied text is real text");
  assert.ok(after.some((t) => t.text === "SC" && t.bbox[1] > 690 && t.bbox[0] >= 95 && t.bbox[0] < 200), "placed at the target rect");
  // Only the area travels: the rest of the source page must not be hidden in the file.
  const outDoc = openPdf(out);
  let streams = "";
  for (let i = 1; i < outDoc.countObjects(); i++) {
    const o = outDoc.newIndirect(i);
    if (o.isStream() && o.get("Subtype").asName() === "Form") streams += new TextDecoder("latin1").decode(o.readStream().asUint8Array());
  }
  assert.ok(streams.length > 0, "the area is a form");
  const glyphs = (streams.match(/\b(Tj|TJ)\b/g) ?? []).length;
  assert.ok(glyphs <= 4, `only the area's text is in the form (${glyphs} text operators)`);
});
