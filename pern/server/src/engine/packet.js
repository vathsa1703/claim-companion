/** Build the claim-preparation packet (PDF) the user reviews before sending to the insurer. */
import PDFDocument from "pdfkit";
import { checklistText, showDate } from "./checks.js";
import { comma } from "./python.js";

const MM = 72 / 25.4;
const MARGIN = { left: 16 * MM, right: 16 * MM, top: 14 * MM, bottom: 14 * MM };
const SIZE = 8.5, LINE = 11, PAD_X = 6, PAD_Y = 3;
const FONTS = { normal: "Helvetica", bold: "Helvetica-Bold", italic: "Helvetica-Oblique" };
const STATUS = { blocker: "Fix before sending", warning: "Check", info: "Expect", ok: "OK" };
const ORDER = ["blocker", "warning", "info", "ok"];

/** The built-in PDF fonts hold only Western characters: write the rupee sign as Rs and anything else unknown as "?". */
const printable = (s) => String(s).replace(/₹\s*/g, "Rs ").replace(/[^\S\u00a0]+/g, " ")
  .replace(/[^\x20-\x7e\xa0-\xff\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026\u20ac]/gu, "?");

/** Split styled parts ([style, text]...) into lines that fit the width. A part starting with "\n" begins a new line.
 *  -> lines of [{style, text, x}]. A word wider than the line is cut. */
function wrap(pdf, parts, width) {
  const lines = [[]];
  let x = 0;
  const newLine = () => { lines.push([]); x = 0; };
  for (const [style, raw] of parts) {
    if (raw.startsWith("\n")) newLine();
    pdf.font(FONTS[style]).fontSize(SIZE);
    const measure = (s) => pdf.widthOfString(s);
    for (let word of printable(raw).split(" ").filter(Boolean)) {
      let gap = x ? measure(" ") : 0;
      if (x && x + gap + measure(word) > width) { newLine(); gap = 0; }
      x += gap;
      while (measure(word) > width && word.length > 1) {
        let n = word.length - 1;
        while (n > 1 && measure(word.slice(0, n)) > width) n--;
        lines.at(-1).push({ style, text: word.slice(0, n), x });
        word = word.slice(n);
        newLine();
      }
      const line = lines.at(-1), last = line.at(-1);
      if (last?.style === style) last.text += ` ${word}`;       // one run per style, so the text can be searched and copied
      else line.push({ style, text: gap && x ? ` ${word}` : word, x: x && x - gap });
      x += measure(word);
    }
  }
  return lines;
}

/** @returns {Promise<Buffer>} */
export function buildPacket({ patient, facts, docs, findings, score }) {
  const pdf = new PDFDocument({ size: "A4", margins: MARGIN, info: { Title: "Claim preparation packet" } });
  const done = new Promise((resolve, reject) => {
    const chunks = [];
    pdf.on("data", (c) => chunks.push(c)).on("end", () => resolve(Buffer.concat(chunks))).on("error", reject);
  });
  const left = MARGIN.left, width = pdf.page.width - MARGIN.left - MARGIN.right, bottom = pdf.page.height - MARGIN.bottom;
  let y = MARGIN.top;

  const newPage = () => { pdf.addPage(); y = MARGIN.top; };
  const room = (height) => { if (y + height > bottom) newPage(); };
  const drawLines = (lines, x, top) => lines.forEach((line, i) => {
    for (const { style, text, x: dx } of line) {
      pdf.font(FONTS[style]).fontSize(SIZE).fillColor("#000000").text(text, x + dx, top + i * LINE, { lineBreak: false });
    }
  });

  const paragraph = (...parts) => {
    for (const line of wrap(pdf, parts, width)) {
      room(LINE);
      drawLines([line], left, y);
      y += LINE;
    }
    y += 4;
  };
  const heading = (text) => {
    room(70);                      // keep a heading together with the first lines under it
    y += 6;
    pdf.font(FONTS.bold).fontSize(12).fillColor("#000000").text(text, left, y, { lineBreak: false });
    y += 20;
  };

  /** Rows of cells (each a list of styled parts). The header repeats on every page; a row taller than a page is split. */
  const table = (widths, header, rows) => {
    const height = (cells) => Math.max(...cells.map((c) => c.length)) * LINE + 2 * PAD_Y;
    const layOut = (cells) => cells.map((parts, i) => wrap(pdf, parts, widths[i] - 2 * PAD_X));
    const draw = (cells, fill) => {
      const h = height(cells);
      let x = left;
      cells.forEach((lines, i) => {
        pdf.lineWidth(0.3).rect(x, y, widths[i], h);
        if (fill) pdf.fillAndStroke(fill, "#808080");
        else pdf.stroke("#808080");
        drawLines(lines, x + PAD_X, y + PAD_Y + 1);
        x += widths[i];
      });
      y += h;
    };
    const head = layOut(header.map((h) => [["normal", h]]));
    const start = () => draw(head, "#eeeeee");
    const pageHeight = bottom - MARGIN.top - height(head);
    start();
    for (const row of rows) {
      let cells = layOut(row);
      if (y + height(cells) > bottom && y > MARGIN.top + height(head)) { newPage(); start(); }
      while (height(cells) > pageHeight) {
        const fit = Math.floor((pageHeight - 2 * PAD_Y) / LINE);
        draw(cells.map((lines) => lines.slice(0, fit)));
        cells = cells.map((lines) => lines.slice(fit));
        newPage();
        start();
      }
      draw(cells);
    }
  };

  // ---- content, in the same order as the Python packet
  pdf.font(FONTS.bold).fontSize(18).text("Claim preparation packet", left, y, { width, align: "center", lineBreak: false });
  y += 34;
  const now = new Date(), pad = (n) => String(n).padStart(2, "0");
  const today = showDate(`${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`);
  paragraph(["normal", "Patient:"], ["bold", `${patient}\u00a0`], ["normal", "Policy:"], ["bold", `${facts.policy_number || "-"}\u00a0`],
    ["normal", `Prepared: ${today}`]);
  paragraph(["bold", `${checklistText(findings)}\u00a0`], ["normal", `(score ${score}/100; not a prediction of approval)`]);
  paragraph(["normal", "This packet helps you prepare a claim. It is not a claim decision: the insurer alone assesses and settles claims. "
    + "Review everything before you send it."]);

  heading("Documents");
  table([52 * MM, 34 * MM, 16 * MM, 76 * MM], ["File", "Type", "Read by", "Key fields"], docs.map((d) => {
    const key = Object.entries(d.dates).map(([k, v]) => `${k}: ${showDate(v)}`);
    if (d.total) key.push(`total Rs ${comma(d.total)}`);
    return [d.name, d.doc_type.replaceAll("_", " "), d.source.toUpperCase(), key.join(", ") || "-"].map((text) => [["normal", text]]);
  }));
  y += 6;

  heading("Checks");
  const sorted = [...findings].sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity));
  table([24 * MM, 95 * MM, 40 * MM, 19 * MM], ["Status", "Finding", "Evidence", "Clause"], sorted.map((f) => [
    [["normal", STATUS[f.severity]]],
    [["bold", f.title], ["normal", `\n${f.detail}`], ...(f.fix ? [["italic", `\n${f.fix}`]] : [])],
    [["normal", f.evidence]],
    [["normal", f.clause || "-"]],
  ]));

  const eligible = findings.filter((f) => f.title.startsWith("Pharmacy bill may be claimable"));
  if (eligible.length) {
    y += 6;
    heading("Potentially eligible expenses identified");
    for (const f of eligible) paragraph(["normal", `${f.evidence}: Rs ${comma(f.amount || 0)} (clause ${f.clause || "-"})`]);
  }
  pdf.end();
  return done;
}
