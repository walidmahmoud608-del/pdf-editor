// Smart guides (pure logic): npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { snap, type GuideItem } from "../src/editor/guides.ts";

const page = { width: 600, height: 800 };
const text = (x0: number, baseline: number, w = 80): GuideItem => ({ bbox: [x0, baseline - 9, x0 + w, baseline + 3], baselines: [baseline] });

test("text dropped near another text's line snaps onto the same baseline and shows the guide", () => {
  const me = text(300, 400);
  const other = text(50, 500);
  // Dragged down by 98.5: 1.5pt short of the other line.
  const r = snap(me, 0, 98.5, [other], page, 3);
  assert.equal(r.dy, 100);
  const g = r.guides.find((g) => g.axis === "y" && g.baseline);
  assert.ok(g, "baseline guide shown");
  assert.equal(g.at, 500);
  assert.equal(g.from, 50, "guide spans from the other text…");
  assert.equal(g.to, 380, "…to the dragged one");
});

test("left edges line up", () => {
  const r = snap(text(100, 300), 48, 0, [text(150, 100)], page, 3);
  assert.equal(r.dx, 50);
  assert.ok(r.guides.some((g) => g.axis === "x" && g.at === 150));
});

test("nothing close: no snap and no guide", () => {
  const r = snap(text(100, 300), 20, 20, [text(400, 700)], page, 3);
  assert.deepEqual([r.dx, r.dy, r.guides.length], [20, 20, 0]);
});

test("baselines win over box edges at the same distance", () => {
  const me: GuideItem = { bbox: [0, 90, 50, 103], baselines: [100] };
  // Its bottom edge would meet a box top at 105, its baseline the other line at 102: both within reach.
  const box: GuideItem = { bbox: [200, 105, 260, 150], baselines: [] };
  const line = text(300, 102);
  const r = snap(me, 0, 0, [box, line], page, 4);
  assert.equal(r.dy, 2);
});
