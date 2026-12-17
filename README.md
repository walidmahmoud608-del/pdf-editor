# محرر PDF — PDF Editor

محرر PDF شبه Canva بيشتغل بالكامل في المتصفح: افتح أي ملف PDF، عدّل أي سطر أو صورة، وشوف الأصلي جنب التعديل.
الملف مش بيترفع على أي سيرفر — كل الشغل على جهازك.

A Canva-like PDF editor that runs fully in the browser. Open any PDF, edit any line or image, and compare the original
with the edited copy side by side. Files never leave the machine.

## Features

- **Edit any line**: double-click a line to edit it in place. Lines are split into style runs, so in
  `Order Placed: January 12` the bold label and the date are edited separately.
- **Keeps alignment**: right-aligned columns (prices) and centred titles grow in the right direction.
- **Arabic**: right-to-left text, ligatures and Arabic-Indic digits are read in the right order and drawn with correct shaping.
- **Images**: move, resize (aspect locked, Shift for free), replace, change opacity, delete, or add new images.
- **Erase area**: drag a box over anything (text, images, line art, even a scanned page) to remove it, with an
  automatic background colour.
- **New text and shapes** anywhere on the page.
- **Side by side**: original | edited, with changed parts highlighted on the original; or either one alone.
- **Changes list** with one-click revert, full undo/redo (`Ctrl+Z` / `Ctrl+Y`), `Ctrl+S` to download.

## How it works

The original content is **really removed** from the file, not covered: edits go through MuPDF redaction
(`src/engine/core.ts`), then the new content is drawn on top.

- Latin text is saved as real, selectable text using the PDF built-in fonts (Helvetica / Times / Courier, which
  match Arial / Times New Roman / Courier New on screen).
- Arabic and other scripts are drawn by the browser (correct shaping) and embedded as a high-resolution image (~360 dpi).
- When an image moves or is replaced, its old pixels are wiped from the file.

```
src/
  engine/      MuPDF engine (runs in a Web Worker): extract lines & images, render, apply edits, export
  editor/      editable objects, undo history, text layout, background sampling
  ui/          page view (original + edited), inspector, icons
tests/         engine tests + a sample PDF (Arabic + English, image, price column)
```

## Run

```powershell
npm install
npm run dev      # http://localhost:5320
npm test         # engine tests (Node 24+)
npm run build    # static site in dist/
```

The build is a static site (no server needed) and can be hosted on any static host, e.g. Vercel.

## Limits

- Scanned PDFs have no text layer: use **erase area** + **text** to change them (no OCR yet).
- The original embedded fonts can't be reused, so an edited line uses the closest standard font (sans / serif / mono).
- Rotated or vertical text is not editable line by line (erase area still works on it).

## License note

MuPDF (`mupdf` on npm) is AGPL-3.0. Using this tool internally is fine; if it is offered to the public as a
service, its source code must be made available to users (or a commercial MuPDF licence obtained from Artifex).
