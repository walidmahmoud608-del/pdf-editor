// Styled ranges inside one text: "Payment Method:" bold and the rest regular, in one box.
// A text has a base style; `spans` lists the ranges whose style differs from it.
import type { StyleSpan, TextObj, TextStyle } from "./model.ts";

export const baseStyle = (o: TextObj): TextStyle => ({
  font: o.font,
  family: o.family,
  bold: o.bold,
  italic: o.italic,
  size: o.size,
  color: o.color,
});

export const styleKey = (s: TextStyle) =>
  JSON.stringify([s.font ?? "", s.family, s.bold, s.italic, Math.round(s.size * 100), s.color.map((v) => Math.round(v * 1000))]);

/** The style of every character. */
export function charStyles(o: TextObj): TextStyle[] {
  const base = baseStyle(o);
  const out: TextStyle[] = new Array(o.text.length).fill(base);
  for (const sp of o.spans ?? []) {
    for (let i = Math.max(0, sp.start); i < Math.min(o.text.length, sp.end); i++) out[i] = sp.style;
  }
  return out;
}

/** Rebuilds the spans from one style per character (adjacent equal styles merge; base-styled text needs none). */
export function withCharStyles(o: TextObj, text: string, styles: TextStyle[]): TextObj {
  const bk = styleKey(baseStyle(o));
  const spans: StyleSpan[] = [];
  for (let i = 0; i < text.length; ) {
    const k = styleKey(styles[i]);
    let j = i + 1;
    while (j < text.length && styleKey(styles[j]) === k) j++;
    if (k !== bk) spans.push({ start: i, end: j, style: { ...styles[i] } });
    i = j;
  }
  const next: TextObj = { ...o, text };
  if (spans.length) next.spans = spans;
  else delete next.spans;
  return next;
}

/** Consecutive ranges of the same style, covering the whole text. */
export function styleRuns(o: TextObj): { start: number; end: number; style: TextStyle }[] {
  if (!o.spans?.length) return o.text ? [{ start: 0, end: o.text.length, style: baseStyle(o) }] : [];
  const styles = charStyles(o);
  const runs: { start: number; end: number; style: TextStyle }[] = [];
  for (let i = 0; i < o.text.length; ) {
    const k = styleKey(styles[i]);
    let j = i + 1;
    while (j < o.text.length && styleKey(styles[j]) === k) j++;
    runs.push({ start: i, end: j, style: styles[i] });
    i = j;
  }
  return runs;
}

/** Replaces the text and keeps every character's style; typed characters take the style of the one before. */
export function editText(o: TextObj, text: string): TextObj {
  if (!o.spans?.length) return { ...o, text };
  const old = o.text;
  let p = 0;
  while (p < old.length && p < text.length && old[p] === text[p]) p++;
  let s = 0;
  while (s < old.length - p && s < text.length - p && old[old.length - 1 - s] === text[text.length - 1 - s]) s++;
  const styles = charStyles(o);
  const inherit = styles[p - 1] ?? styles[old.length - s] ?? baseStyle(o);
  const inserted = text.length - p - s;
  return withCharStyles(o, text, [...styles.slice(0, p), ...new Array(inserted).fill(inherit), ...styles.slice(old.length - s)]);
}

/** Changes the style of a range; the whole text when the range covers it (also its base style). */
export function styleRange(o: TextObj, start: number, end: number, patch: Partial<TextStyle>): TextObj {
  start = Math.max(0, Math.min(start, o.text.length));
  end = Math.max(start, Math.min(end, o.text.length));
  const whole = start === 0 && end === o.text.length;
  if (whole && !o.text) return { ...o, ...patch };
  const styles = charStyles(o).map((st, i) => (i >= start && i < end ? { ...st, ...patch } : st));
  return withCharStyles(whole ? { ...o, ...patch } : o, o.text, styles);
}

/** Style shown for a range: that of its first character. */
export function styleAt(o: TextObj, start: number): TextStyle {
  return charStyles(o)[Math.max(0, Math.min(start, o.text.length - 1))] ?? baseStyle(o);
}
