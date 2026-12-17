// The highlighter: where a stroke lands on the lines of text under it.
import type { Rect } from "../engine/types.ts";

/**
 * Where a highlighter stroke lands: a click marks the whole line under it; a drag marks the part of
 * every line it crosses. Away from text, a drag keeps the box as drawn.
 */
export function highlightRects(drawn: Rect, click: boolean, lines: Rect[]): Rect[] {
  const pad = 0.8;
  if (click) {
    const [x, y] = [drawn[0], drawn[1]];
    const hit = lines
      .filter((l) => x >= l[0] - 2 && x <= l[2] + 2 && y >= l[1] - 1 && y <= l[3] + 1)
      .sort((a, b) => a[3] - a[1] - (b[3] - b[1]))[0];
    return hit ? [[hit[0] - pad, hit[1], hit[2] + pad, hit[3]]] : [];
  }
  const crossed = lines.filter((l) => {
    const overlapY = Math.min(l[3], drawn[3]) - Math.max(l[1], drawn[1]);
    return overlapY > (l[3] - l[1]) * 0.3 && Math.min(l[2], drawn[2]) > Math.max(l[0], drawn[0]);
  });
  if (!crossed.length) return [drawn];
  // Pieces of text on the same line (a label and its value, say) make one strip, like a real highlighter.
  const rows: Rect[] = [];
  for (const l of [...crossed].sort((p, q) => p[1] - q[1] || p[0] - q[0])) {
    const row = rows.find((r) => Math.min(r[3], l[3]) - Math.max(r[1], l[1]) > Math.min(r[3] - r[1], l[3] - l[1]) * 0.5);
    if (row) {
      row[0] = Math.min(row[0], l[0]);
      row[1] = Math.min(row[1], l[1]);
      row[2] = Math.max(row[2], l[2]);
      row[3] = Math.max(row[3], l[3]);
    } else rows.push([...l] as Rect);
  }
  return rows.map((l) => [Math.max(l[0] - pad, drawn[0]), l[1], Math.min(l[2] + pad, drawn[2]), l[3]] as Rect);
}
