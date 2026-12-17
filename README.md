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
- **Same font**: edited and new text uses the PDF's own embedded fonts (every font of every open file is in the
  font list), so a line continues in exactly the same typeface. Any letter can be typed: letters missing from the
  embedded subset come from the installed font of the same name. Fonts installed on the computer can be added too
  (Chrome / Edge).
- **Style part of a text**: select a word or a line inside a text (on the page or in the side panel) and change
  only its font, size, colour, bold or italic (`Ctrl+B` / `Ctrl+I` while typing). Each part is saved in its own font.
- **Highlighter**: click a line to highlight it, or drag across part of a line or several lines (one strip per line).
  Five colours. It is saved in "multiply" mode, so the text under it stays sharp and stays real text.
- **Smart guides**: while dragging, a magenta line shows when an item sits on the same line (baseline) or the same
  edge / centre as another item, or the page centre, and it snaps there. Hold `Ctrl` to move freely.
- **Format brush**: pick a text's style (font, size, colour, bold, italic) and click other texts to apply it,
  in the same file or another one. New text continues in the last style used.
- **Several PDFs at once** in tabs. `Ctrl+C` / `Ctrl+V` copies any text, image or shape from one file to another.
  **Copy area** copies any rectangle of a page (a stamp, signature, logo, table) as vector content, so it stays
  sharp and its text stays real text.
- **New text and shapes** anywhere on the page.
- **Side by side**: original | edited, with changed parts highlighted on the original; or either one alone.
- **Changes list** with one-click revert, full undo/redo (`Ctrl+Z` / `Ctrl+Y`), `Ctrl+S` to download.

## How it works

The original content is **really removed** from the file, not covered: edits go through MuPDF redaction
(`src/engine/core.ts`), then the new content is drawn on top.

- Latin text is saved as real, selectable text in the chosen font: the PDF's embedded font file when it has every
  letter, otherwise the PDF built-in fonts (Helvetica / Times / Courier) for the basic families.
- When the embedded font lacks a letter, or the text is in a font that isn't embedded, the text is saved as a
  high-resolution image so it looks exactly as on screen.
- A copied area becomes a Form XObject made from the source page with everything outside the area removed by
  redaction, so nothing else of the source page travels into the other file.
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
- PDF fonts are usually embedded as subsets: a letter the original file never used isn't in the file, so a line
  with such letters is saved as an image (it looks the same, but isn't selectable text).
- Copy area copies the original content of the page, not unsaved edits on it.
- Rotated or vertical text is not editable line by line (erase area still works on it).

## License

AGPL-3.0-or-later (see [LICENSE](LICENSE)), the licence of MuPDF (`mupdf` on npm), which this tool is built on.
The hosted editor links to this repository, so everyone who uses it can get its source code.
