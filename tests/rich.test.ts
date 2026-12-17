// Styled ranges inside one text (pure logic, no browser needed): npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import type { TextObj } from "../src/editor/model.ts";
import { editText, styleAt, styleRange, styleRuns } from "../src/editor/rich.ts";

const text = (t: string): TextObj => ({
  kind: "text",
  id: "t",
  page: 0,
  x: 0,
  baseline: 10,
  anchor: "left",
  text: t,
  size: 10,
  color: [0, 0, 0],
  family: "sans",
  bold: false,
  italic: false,
  opacity: 1,
  lineHeight: 1.2,
});

test("styling a part of a text leaves the rest as it was", () => {
  const o = styleRange(text("Payment Method:\nAmerican Express"), 0, 15, { bold: true });
  assert.deepEqual(o.spans?.map((s) => [s.start, s.end, s.style.bold]), [[0, 15, true]]);
  assert.equal(styleAt(o, 3).bold, true);
  assert.equal(styleAt(o, 20).bold, false);
  assert.equal(o.bold, false, "base style unchanged");
});

test("styling the whole text changes its own style and drops ranges", () => {
  let o = styleRange(text("abc"), 0, 1, { color: [1, 0, 0] });
  o = styleRange(o, 0, 3, { color: [1, 0, 0] });
  assert.deepEqual(o.color, [1, 0, 0]);
  assert.equal(o.spans, undefined);
});

test("typing keeps every character's style and new letters take the one before", () => {
  let o = styleRange(text("Total: 10"), 0, 6, { bold: true });
  o = editText(o, "Totals: 10"); // a letter typed inside the bold part
  assert.deepEqual(styleRuns(o).map((r) => [o.text.slice(r.start, r.end), r.style.bold]), [["Totals:", true], [" 10", false]]);
  o = editText(o, "Totals: 1000"); // typed at the end, regular
  assert.deepEqual(styleRuns(o).map((r) => [o.text.slice(r.start, r.end), r.style.bold]), [["Totals:", true], [" 1000", false]]);
  o = editText(o, "1000"); // the bold part deleted
  assert.equal(o.spans, undefined);
});

test("adjacent ranges with the same style merge", () => {
  let o = styleRange(text("abcdef"), 0, 2, { size: 14 });
  o = styleRange(o, 2, 4, { size: 14 });
  assert.deepEqual(o.spans?.map((s) => [s.start, s.end]), [[0, 4]]);
});
