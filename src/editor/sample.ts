// Picks the background colour around an area of a rendered page (for erasing).
import type { Rect, RGB } from "../engine/types.ts";

const canvases = new Map<string, Promise<{ c: CanvasRenderingContext2D; scale: number }>>();

function load(url: string, pageWidth: number) {
  let p = canvases.get(url);
  if (!p) {
    p = new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const c = canvas.getContext("2d", { willReadFrequently: true })!;
        c.drawImage(img, 0, 0);
        resolve({ c, scale: img.naturalWidth / pageWidth });
      };
      img.onerror = reject;
      img.src = url;
    });
    if (canvases.size > 30) canvases.clear();
    canvases.set(url, p);
  }
  return p;
}

/** Median colour of a thin ring just outside `rect`. */
export async function sampleBackground(url: string, pageWidth: number, rect: Rect): Promise<RGB> {
  const { c, scale } = await load(url, pageWidth);
  const W = c.canvas.width;
  const H = c.canvas.height;
  const x0 = Math.max(0, Math.floor(rect[0] * scale) - 3);
  const y0 = Math.max(0, Math.floor(rect[1] * scale) - 3);
  const x1 = Math.min(W - 1, Math.ceil(rect[2] * scale) + 3);
  const y1 = Math.min(H - 1, Math.ceil(rect[3] * scale) + 3);
  const data = c.getImageData(0, 0, W, H).data;
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const take = (x: number, y: number) => {
    const i = (y * W + x) * 4;
    rs.push(data[i]);
    gs.push(data[i + 1]);
    bs.push(data[i + 2]);
  };
  const stepX = Math.max(1, Math.floor((x1 - x0) / 60));
  const stepY = Math.max(1, Math.floor((y1 - y0) / 60));
  for (let x = x0; x <= x1; x += stepX) {
    take(x, y0);
    take(x, y1);
  }
  for (let y = y0; y <= y1; y += stepY) {
    take(x0, y);
    take(x1, y);
  }
  const med = (a: number[]) => a.sort((p, q) => p - q)[a.length >> 1] / 255;
  return [med(rs), med(gs), med(bs)];
}
