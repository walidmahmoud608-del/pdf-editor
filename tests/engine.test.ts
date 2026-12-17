// Engine tests (Node 24 runs TypeScript directly): npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { exportPdf, extractPage, imagePng, openPdf } from "../src/engine/core.ts";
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
      draw: [{ type: "text", x: price.bbox[2] - 30, baseline: price.baseline, size: price.size, color: [0, 0, 0], font: "Helvetica", text: "$30.00" }],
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
