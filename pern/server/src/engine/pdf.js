/** Text from PDFs and photos. extractPdf() follows pdfplumber's extract_text(): every character is placed on the page,
 *  characters are grouped into lines by height, ordered left to right, and split into words where there is a gap.
 *  Photos and scanned PDFs go through the Tesseract command line tool. */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { AnnotationMode, getDocument, OPS, Util } from "pdfjs-dist/legacy/build/pdf.mjs";

const TOLERANCE = 3;                  // points, pdfplumber's default for both directions
const OCR_DPI = 200;
const MAX_PIXELS = 40_000_000;        // an unusually large scanned page is rendered at less than 200 dpi
const MAX_IMAGE_PIXELS = 100_000_000;  // about 10,000 x 10,000: no phone photo is larger
const OCR_TIMEOUT = 120_000;
const LIGATURES = { "ﬀ": "ff", "ﬃ": "ffi", "ﬄ": "ffl", "ﬁ": "fi", "ﬂ": "fl", "ﬆ": "st", "ﬅ": "st" };

/** An error whose message can be shown to the user as it is; `status` is the matching HTTP status. */
const userError = (message, status, cause) => Object.assign(new Error(message, { cause }), { status });

// ---------------------------------------------------------------- opening a PDF
const pdfjsDir = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")).replaceAll("\\", "/");

/** Open a PDF, call use(page) for each page in turn and return the results. */
async function withPdf(buffer, use, options = {}, maxPages = Infinity) {
  const task = getDocument({
    data: new Uint8Array(buffer),      // a copy: pdf.js takes ownership of what it is given
    verbosity: 0,
    fontExtraProperties: true,         // gives each font's descent
    cMapUrl: `${pdfjsDir}/cmaps/`,
    cMapPacked: true,
    wasmUrl: `${pdfjsDir}/wasm/`,
    iccUrl: `${pdfjsDir}/iccs/`,
    ...options,
  });
  try {
    let pdf;
    try {
      pdf = await task.promise;
    } catch (e) {
      throw e?.name === "PasswordException"
        ? userError("This PDF is password protected. Remove the password and upload it again.", 400, e)
        : userError("This PDF could not be opened. It may be damaged; save or download it again and retry.", 400, e);
    }
    if (pdf.numPages > maxPages) {
      throw userError(`This PDF has ${pdf.numPages} pages, which is more than the ${maxPages} we read at once. Please upload only the pages for this claim.`, 400);
    }
    const out = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      out.push(await use(page));
      page.cleanup();
    }
    return out;
  } finally {
    await task.destroy();
  }
}

// ---------------------------------------------------------------- characters with their place on the page
/** Follow the page's text operators and return [{text, x0, x1, top, bottom, upright}], with y growing downwards. */
async function pageChars(page) {
  const { fnArray, argsArray } = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
  // a font can arrive a little later than the operators that use it
  const fonts = new Map();
  const load = (name) => fonts.has(name) || fonts.set(name, new Promise((resolve) => { page.commonObjs.get(name, resolve); }));
  fnArray.forEach((fn, i) => {
    if (fn === OPS.setFont) load(argsArray[i][0]);
    if (fn === OPS.setGState) for (const [key, value] of argsArray[i][0]) if (key === "Font") load(value[0]);
  });
  for (const [name, font] of fonts) fonts.set(name, await font);

  const chars = [];
  const stack = [];
  let s = {
    ctm: page.getViewport({ scale: 1 }).transform, tm: [1, 0, 0, 1, 0, 0], x: 0, y: 0, lineX: 0, lineY: 0,
    font: null, size: 0, charSpace: 0, wordSpace: 0, scale: 1, leading: 0, rise: 0,
  };
  const save = () => stack.push({ ...s });
  const restore = () => { if (stack.length) s = stack.pop(); };
  const move = (x, y) => { s.x = s.lineX += x; s.y = s.lineY += y; };
  const setMatrix = (m) => { s.tm = m; s.x = s.y = s.lineX = s.lineY = 0; };
  const setFont = (name, size) => { s.font = fonts.get(name); s.size = size; };

  const show = (glyphs) => {
    const { font, size, scale } = s;
    const em = size * (font?.isType3Font && font.fontMatrix ? font.fontMatrix[0] : 0.001);   // one glyph unit
    const descent = -Math.abs(font?.descent || 0) * size;
    const m = Util.transform(s.ctm, s.tm);
    const upright = m[0] * -m[3] * scale > 0 && m[1] * m[2] >= 0;
    for (const glyph of glyphs) {
      if (typeof glyph === "number") {                  // kerning, in thousandths
        if (font?.vertical) s.y -= glyph * 0.001 * size;
        else s.x -= glyph * 0.001 * size * scale;
        continue;
      }
      const spacing = s.charSpace + (glyph.isSpace ? s.wordSpace : 0);
      let corners;
      if (font?.vertical && glyph.vmetric) {
        const [advance, vx, vy] = glyph.vmetric;
        const x = s.x - vx * em, y = s.y + s.rise + size - vy * em;
        corners = [x, y + advance * em, x + size, y];
        s.y += advance * em + spacing;
      } else {
        const advance = glyph.width * em * scale, y = s.y + s.rise + descent;
        corners = [s.x, y, s.x + advance, y + size];
        s.x += advance + spacing * scale;
      }
      const text = (LIGATURES[glyph.unicode] ?? glyph.unicode ?? "").replaceAll("\0", "");
      if (!text) continue;
      const [l, b, r, t] = corners;
      const points = [[l, b], [r, b], [l, t], [r, t]];
      const xs = points.map(([x, y]) => m[0] * x + m[2] * y + m[4]);
      const ys = points.map(([x, y]) => m[1] * x + m[3] * y + m[5]);
      chars.push({ text, upright, x0: Math.min(...xs), x1: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) });
    }
  };

  fnArray.forEach((fn, i) => {
    const a = argsArray[i];
    switch (fn) {
      case OPS.save: save(); break;
      case OPS.restore: restore(); break;
      case OPS.transform: s.ctm = Util.transform(s.ctm, a); break;
      case OPS.paintFormXObjectBegin:
        save();
        if (a?.[0]) s.ctm = Util.transform(s.ctm, a[0]);
        break;
      case OPS.paintFormXObjectEnd: restore(); break;
      case OPS.beginText: setMatrix([1, 0, 0, 1, 0, 0]); break;
      case OPS.setTextMatrix: setMatrix(Array.from(a[0])); break;
      case OPS.setCharSpacing: s.charSpace = a[0]; break;
      case OPS.setWordSpacing: s.wordSpace = a[0]; break;
      case OPS.setHScale: s.scale = a[0] / 100; break;
      case OPS.setLeading: s.leading = a[0]; break;
      case OPS.setTextRise: s.rise = a[0]; break;
      case OPS.setFont: setFont(a[0], a[1]); break;
      case OPS.setGState:
        for (const [key, value] of a[0]) if (key === "Font") setFont(value[0], value[1]);
        break;
      case OPS.moveText: move(a[0], a[1]); break;
      case OPS.setLeadingMoveText: s.leading = -a[1]; move(a[0], a[1]); break;
      case OPS.nextLine: move(0, -s.leading); break;
      case OPS.showText: show(a[0]); break;
      default:
    }
  });
  return chars;
}

// ---------------------------------------------------------------- characters -> words -> lines
/** Group by a coordinate: a value within the tolerance of the next smaller one belongs to the same group.
 *  -> Map from value to group number. */
function groupNumbers(list, key) {
  const groupOf = new Map();
  let last = -Infinity, n = -1;
  for (const v of [...new Set(list.map(key))].sort((a, b) => a - b)) {
    if (v > last + TOLERANCE) n++;
    groupOf.set(v, n);
    last = v;
  }
  return groupOf;
}

function toWords(chars) {
  const [start, end, across] = chars[0].upright ? ["x0", "x1", "top"] : ["top", "bottom", "x0"];   // sideways text: top to bottom
  const groupOf = groupNumbers(chars, (c) => c[across]);
  const lines = Array.from({ length: new Set(groupOf.values()).size }, () => []);
  for (const c of chars) lines[groupOf.get(c[across])].push(c);
  const words = [];
  for (const line of lines) {
    line.sort((a, b) => a[start] - b[start]);
    let word = null, prev = null;
    for (const c of line) {
      if (!c.text.trim()) { word = null; continue; }
      if (!word || c[start] > prev[end] + TOLERANCE || Math.abs(c[across] - prev[across]) > TOLERANCE) {
        word = { text: "", top: c.top };
        words.push(word);
      }
      word.text += c.text;
      word.top = Math.min(word.top, c.top);
      prev = c;
    }
  }
  return words;
}

function charsToText(chars) {
  const words = [];
  for (let i = 0; i < chars.length;) {          // runs of upright and of sideways text are read separately
    let j = i;
    while (j < chars.length && chars[j].upright === chars[i].upright) j++;
    words.push(...toWords(chars.slice(i, j)));
    i = j;
  }
  const lineOf = groupNumbers(words, (w) => w.top);
  return words.map((w, i) => {
    if (!i) return w.text;
    return (lineOf.get(w.top) === lineOf.get(words[i - 1].top) ? " " : "\n") + w.text;
  }).join("");
}

/** The text of each page of a digital PDF ("" for a page that is only a picture). */
/** `maxPages`: refuse a longer PDF with a message for the user (claim documents are short; policies can be long). */
export const extractPdf = (buffer, { maxPages = Infinity } = {}) => withPdf(buffer, async (page) => charsToText(await pageChars(page)), {}, maxPages);

// ---------------------------------------------------------------- OCR
/** 8-bit grayscale as a PGM file, with the same weights as Pillow's convert("L"). Needs no encoder and loses nothing. */
function toPgm(canvas) {
  const { width, height } = canvas;
  const { data } = canvas.getContext("2d").getImageData(0, 0, width, height);
  const gray = Buffer.alloc(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = (data[p] * 19595 + data[p + 1] * 38470 + data[p + 2] * 7471 + 0x8000) >> 16;
  }
  return Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`), gray]);
}

const run = (exe, args, env) => new Promise((resolve, reject) => {
  execFile(exe, args, { env, windowsHide: true, timeout: OCR_TIMEOUT, maxBuffer: 32 * 1024 * 1024, encoding: "utf8" },
    (err, stdout) => (err ? reject(err) : resolve(stdout)));
});

async function tesseract(file) {
  const env = { ...process.env };
  const scoop = join(homedir(), "scoop");
  const languages = join(scoop, "apps", "tesseract-languages", "current");
  if (!env.TESSDATA_PREFIX && existsSync(languages)) env.TESSDATA_PREFIX = languages;
  for (const exe of ["tesseract", join(scoop, "shims", "tesseract.exe"), "C:\\Program Files\\Tesseract-OCR\\tesseract.exe"]) {
    try {
      const out = await run(exe, [file, "stdout", "--psm", "6", "-c", "page_separator="], env);
      return out.replace(/\r\n/g, "\n");
    } catch (e) {
      if (e.code !== "ENOENT") throw userError("This photo could not be read. Try a clearer photo, or upload the PDF.", 400, e);
    }
  }
  throw userError("Photos and scanned documents cannot be read because Tesseract OCR is not installed on the server. "
    + "Install Tesseract and restart the server, or upload digital PDFs instead.", 500);
}

async function ocrCanvas(canvas) {
  const dir = await mkdtemp(join(tmpdir(), "claim-ocr-"));
  try {
    const file = join(dir, "page.pgm");
    await writeFile(file, toPgm(canvas));
    return await tesseract(file);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

function whiteCanvas(width, height) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  return canvas;
}

/** Width and height from a PNG header, or [0, 0] for any other format. */
const pngSize = (b) => (b.length > 24 && b.readUInt32BE(0) === 0x89504e47 ? [b.readUInt32BE(16), b.readUInt32BE(20)] : [0, 0]);

/** Text of a photo (PNG, JPEG, WebP...). */
export async function ocrImage(buffer) {
  const [w, h] = pngSize(buffer);      // checked before decoding: a huge picture can take a minute to open
  if (w * h > MAX_IMAGE_PIXELS) throw userError("This photo is too large to read. Please take or save it at a smaller size and upload it again.", 400);
  let image;
  try {
    image = await loadImage(Buffer.from(buffer));
  } catch (e) {
    throw userError("This file is not a photo or PDF that can be opened. Upload a PDF, PNG or JPG.", 400, e);
  }
  const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (image.width * image.height)));   // one big photo must not use all the memory
  const canvas = whiteCanvas(Math.ceil(image.width * scale), Math.ceil(image.height * scale));
  canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
  return ocrCanvas(canvas);
}

/** Text of each page of a scanned PDF: render at 200 dpi, then OCR. */
export const ocrPdf = (buffer, { maxPages = Infinity } = {}) => withPdf(buffer, async (page) => {
  const { width, height } = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(OCR_DPI / 72, Math.sqrt(MAX_PIXELS / (width * height))) });
  const canvas = whiteCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  await page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport }).promise;
  return ocrCanvas(canvas);
}, { standardFontDataUrl: `${pdfjsDir}/standard_fonts/` }, maxPages);        // only to draw: for reading, the fonts' own metrics are the right ones
