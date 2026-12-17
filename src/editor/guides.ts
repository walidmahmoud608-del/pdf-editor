// Smart guides: while an item is dragged, snap it to the lines (baselines), edges and centres
// of the other items on the page and show the line it lines up with, like Photoshop.
import type { Rect } from "../engine/types.ts";

/** What an item offers to line up with: its box and, for text, the baseline of each line. */
export interface GuideItem {
  bbox: Rect;
  baselines: number[];
}

/** A line to draw: vertical at x (from y0 to y1) or horizontal at y (from x0 to x1). */
export type Guide = { axis: "x"; at: number; from: number; to: number } | { axis: "y"; at: number; from: number; to: number; baseline: boolean };

interface Feature {
  at: number;
  /** Extent of the item along the other axis, for drawing the guide. */
  lo: number;
  hi: number;
  baseline: boolean;
}

function xFeatures(it: GuideItem): Feature[] {
  const [x0, y0, x1, y1] = it.bbox;
  return [x0, (x0 + x1) / 2, x1].map((at) => ({ at, lo: y0, hi: y1, baseline: false }));
}

function yFeatures(it: GuideItem): Feature[] {
  const [x0, y0, x1, y1] = it.bbox;
  return [
    ...[y0, (y0 + y1) / 2, y1].map((at) => ({ at, lo: x0, hi: x1, baseline: false })),
    ...it.baselines.map((at) => ({ at, lo: x0, hi: x1, baseline: true })),
  ];
}

const moved = (it: GuideItem, dx: number, dy: number): GuideItem => ({
  bbox: [it.bbox[0] + dx, it.bbox[1] + dy, it.bbox[2] + dx, it.bbox[3] + dy],
  baselines: it.baselines.map((b) => b + dy),
});

/**
 * Snaps `item`, already moved by (dx, dy), to the other items and the page centre.
 * Baselines only line up with baselines, edges and centres with edges and centres.
 * Returns the corrected move and the guides to show.
 */
export function snap(
  item: GuideItem,
  dx: number,
  dy: number,
  others: GuideItem[],
  page: { width: number; height: number },
  tolerance: number,
): { dx: number; dy: number; guides: Guide[] } {
  const pageX: Feature = { at: page.width / 2, lo: 0, hi: page.height, baseline: false };
  const pageY: Feature = { at: page.height / 2, lo: 0, hi: page.width, baseline: false };
  const tx = [...others.flatMap(xFeatures), pageX];
  const ty = [...others.flatMap(yFeatures), pageY];

  const best = (mine: Feature[], targets: Feature[]) => {
    let pick: { shift: number; dist: number } | null = null;
    for (const m of mine) {
      for (const t of targets) {
        if (m.baseline !== t.baseline) continue;
        const dist = Math.abs(t.at - m.at);
        // Prefer lining up text on the same line over edges.
        const score = dist - (m.baseline ? tolerance * 0.25 : 0);
        if (dist <= tolerance && (!pick || score < pick.dist)) pick = { shift: t.at - m.at, dist: score };
      }
    }
    return pick;
  };

  const at = moved(item, dx, dy);
  const sx = best(xFeatures(at), tx);
  const sy = best(yFeatures(at), ty);
  const ndx = dx + (sx?.shift ?? 0);
  const ndy = dy + (sy?.shift ?? 0);

  // Guides: every target line the snapped item now sits exactly on.
  const final = moved(item, ndx, ndy);
  const eps = 0.01;
  const guides: Guide[] = [];
  if (sx) {
    for (const m of xFeatures(final)) {
      const hits = tx.filter((t) => Math.abs(t.at - m.at) < eps);
      if (!hits.length) continue;
      guides.push({ axis: "x", at: m.at, from: Math.min(m.lo, ...hits.map((h) => h.lo)), to: Math.max(m.hi, ...hits.map((h) => h.hi)) });
    }
  }
  if (sy) {
    for (const m of yFeatures(final)) {
      const hits = ty.filter((t) => t.baseline === m.baseline && Math.abs(t.at - m.at) < eps);
      if (!hits.length) continue;
      guides.push({ axis: "y", at: m.at, from: Math.min(m.lo, ...hits.map((h) => h.lo)), to: Math.max(m.hi, ...hits.map((h) => h.hi)), baseline: m.baseline });
    }
  }
  return { dx: ndx, dy: ndy, guides: dedupe(guides) };
}

function dedupe(guides: Guide[]): Guide[] {
  const seen = new Set<string>();
  return guides.filter((g) => {
    const k = `${g.axis}${g.at.toFixed(2)}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
