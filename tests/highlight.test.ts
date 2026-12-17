// Highlighter placement (pure logic): npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { highlightRects } from "../src/editor/highlight.ts";

test("a click highlights the whole line under it; a drag marks the part of each line it crosses", () => {
  const lines: [number, number, number, number][] = [
    [50, 100, 250, 112],
    [50, 116, 200, 128],
    [300, 100, 400, 112],
  ];
  assert.deepEqual(highlightRects([120, 105, 120, 105], true, lines), [[49.2, 100, 250.8, 112]]);
  assert.deepEqual(highlightRects([500, 500, 500, 500], true, lines), [], "a click away from text marks nothing");
  const r = highlightRects([100, 104, 180, 124], false, lines);
  assert.deepEqual(r, [[100, 100, 180, 112], [100, 116, 180, 128]], "two lines, cut to the drag, full line height");
  assert.deepEqual(highlightRects([10, 300, 60, 340], false, lines), [[10, 300, 60, 340]], "away from text: the box as drawn");
});

test("a label and its value on the same line make one strip", () => {
  const lines: [number, number, number, number][] = [
    [418, 612, 509, 626],
    [522, 612, 565, 626],
    [411, 627, 509, 640],
    [519, 627, 565, 640],
  ];
  assert.deepEqual(highlightRects([400, 615, 580, 636], false, lines), [
    [417.2, 612, 565.8, 626],
    [410.2, 627, 565.8, 640],
  ]);
});
