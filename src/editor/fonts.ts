// Fonts available for editing, shared by every open PDF:
//  - fonts embedded in the open PDFs (the exact look of the original text),
//  - optionally the fonts installed on this computer (Local Font Access).
import { useSyncExternalStore } from "react";
import type { DocFont, FontFamily } from "../engine/types.ts";

export interface FontEntry {
  /** Key stored on text objects. */
  name: string;
  label: string;
  source: "document" | "device";
  /** CSS families, in order: the loaded font files, then the installed font of the same name. */
  css: string[];
  bold: boolean;
  italic: boolean;
  /** Generic family used as the last fallback and for the built-in PDF fonts. */
  family: FontFamily;
  /** Titles of the documents it comes from. */
  docs: string[];
  /** A font file is available (embedded in the PDF, or installed). */
  embedded: boolean;
  /** Font files for saving as real text. */
  files: () => Promise<Uint8Array[]>;
}

const entries = new Map<string, FontEntry>();
let version = 0;
const listeners = new Set<() => void>();
const bump = () => {
  version++;
  for (const l of listeners) l();
};

export function useFontsVersion(): number {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
  );
}
export const fontsVersion = () => version;
export const getFont = (name: string | undefined) => (name ? entries.get(name) : undefined);
export const allFonts = () => [...entries.values()];

export const isBoldName = (n: string) => /bold|black|heavy|semibold|demi/i.test(n);
export const isItalicName = (n: string) => /italic|oblique/i.test(n);

export function familyOf(name: string): FontFamily {
  if (/courier|mono|consol/i.test(name)) return "mono";
  if (/times|serif|georgia|garamond|cambria|minion|book|roman/i.test(name) && !/sans/i.test(name)) return "serif";
  return "sans";
}

/** The installed font a PDF font name most likely refers to: "TimesNewRomanPSMT" → "Times New Roman". */
export function installedName(pdfName: string): string {
  let n = pdfName.replace(/^[A-Z]{6}\+/, "").split(/[-,]/)[0];
  n = n.replace(/(PSMT|PS|MT)$/, "");
  n = n.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
  if (/^Helvetica/i.test(n)) return "Arial";
  return n.trim();
}

let faceCounter = 0;
const quote = (f: string) => `"${f.replace(/"/g, "")}"`;

/** Registers the fonts of one open PDF. */
export async function addDocumentFonts(docTitle: string, fonts: DocFont[]) {
  for (const f of fonts) {
    const known = entries.get(f.name);
    if (known) {
      if (!known.docs.includes(docTitle)) known.docs.push(docTitle);
      continue;
    }
    const bold = isBoldName(f.name);
    const italic = isItalicName(f.name);
    const css: string[] = [];
    // Each subset becomes its own face; listing them in order makes the browser
    // take every glyph from the first subset that has it.
    for (const file of f.files) {
      const family = `pe-font-${faceCounter++}`;
      try {
        const face = new FontFace(family, file.slice().buffer as ArrayBuffer, {
          weight: bold ? "700" : "400",
          style: italic ? "italic" : "normal",
        });
        await face.load();
        document.fonts.add(face);
        css.push(family);
      } catch {
        // Some embedded formats (bare CFF, Type 1) can't be loaded by browsers.
      }
    }
    css.push(installedName(f.name));
    entries.set(f.name, {
      name: f.name,
      label: f.name,
      source: "document",
      css,
      bold,
      italic,
      family: familyOf(f.name),
      docs: [docTitle],
      embedded: f.files.length > 0,
      files: async () => f.files,
    });
  }
  bump();
}

interface LocalFontData {
  family: string;
  fullName: string;
  postscriptName: string;
  style: string;
  blob(): Promise<Blob>;
}

/** Adds every font installed on this computer (asks the browser for permission once). */
export async function addDeviceFonts(): Promise<number> {
  const query = (window as unknown as { queryLocalFonts?: () => Promise<LocalFontData[]> }).queryLocalFonts;
  if (!query) throw new Error("المتصفح ده مش بيسمح بقراءة خطوط الجهاز. جرّب Chrome أو Edge.");
  const list = await query();
  let added = 0;
  for (const fd of list) {
    const name = `device:${fd.postscriptName}`;
    if (entries.has(name)) continue;
    const bold = isBoldName(fd.style);
    const italic = isItalicName(fd.style);
    const family = `pe-font-${faceCounter++}`;
    let loaded: Promise<void> | null = null;
    let files: Uint8Array[] | null = null;
    const entry: FontEntry = {
      name,
      label: fd.fullName,
      source: "device",
      css: [family, fd.family],
      bold,
      italic,
      family: familyOf(fd.family),
      docs: [],
      embedded: true,
      files: async () => {
        files ??= [new Uint8Array(await (await fd.blob()).arrayBuffer())];
        return files;
      },
    };
    // Load the face only when a text first uses it.
    Object.defineProperty(entry, "ensure", {
      value: () => {
        loaded ??= (async () => {
          const face = new FontFace(family, `local("${fd.postscriptName}")`, {
            weight: bold ? "700" : "400",
            style: italic ? "italic" : "normal",
          });
          await face.load();
          document.fonts.add(face);
          bump();
        })().catch(() => {});
        return loaded;
      },
    });
    entries.set(name, entry);
    added++;
  }
  bump();
  return added;
}

/** Makes sure a font used on screen is loaded (installed fonts load on first use). */
export function ensureFont(name: string | undefined) {
  const e = name ? (entries.get(name) as (FontEntry & { ensure?: () => Promise<void> }) | undefined) : undefined;
  e?.ensure?.();
}

/** CSS font-family list for a text. */
export function cssFamilies(fontName: string | undefined, generic: string): string {
  const e = getFont(fontName);
  if (!e) return generic;
  return [...e.css.map(quote), generic].join(", ");
}

/** Base family of a font, to find its bold / italic sibling: "Arial-BoldMT" and "ArialMT" → "Arial". */
const baseOf = (e: FontEntry) => e.css[e.css.length - 1].toLowerCase();

/** The same font in another weight or slant, if one is available. */
export function variantOf(name: string | undefined, bold: boolean, italic: boolean): string | undefined {
  const e = getFont(name);
  if (!e) return name;
  if (e.bold === bold && e.italic === italic) return name;
  const match = allFonts().find((x) => x.source === e.source && baseOf(x) === baseOf(e) && x.bold === bold && x.italic === italic);
  return match ? match.name : name;
}

export const STANDARD_14 = /^(Helvetica|Times|Courier|Arial|ArialMT)/;
