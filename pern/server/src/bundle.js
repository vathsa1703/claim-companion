/**
 * The claim-ready PDF: the request letter, an index of enclosures, then every document as a labelled annexure
 * (PDF pages are copied as they are; a photo becomes a full page). Built in memory and returned; nothing is stored.
 */
import PDFDocument from "pdfkit";
import { PDFDocument as PdfLib, StandardFonts, rgb } from "pdf-lib";
import { UserError } from "./errors.js";

const A4 = [595.28, 841.89];
export const MAX_BUNDLE_PAGES = 400;
const ascii = (s) => String(s ?? "").replace(/[^\x20-\x7E]/g, "?");

function cover({ subject, body, enclosures }) {
  const pdf = new PDFDocument({ size: "A4", margin: 56, info: { Title: ascii(subject) || "Claim request" } });
  const done = new Promise((resolve, reject) => {
    const chunks = [];
    pdf.on("data", (c) => chunks.push(c)).on("end", () => resolve(Buffer.concat(chunks))).on("error", reject);
  });
  pdf.font("Helvetica-Bold").fontSize(12).text("To: The Claims Department");
  pdf.moveDown(0.4).text(`Subject: ${ascii(subject)}`);
  pdf.moveDown().font("Helvetica").fontSize(11).text(ascii(body), { lineGap: 2 });
  pdf.moveDown().font("Helvetica-Bold").text("Enclosures");
  pdf.font("Helvetica").fontSize(10.5);
  enclosures.forEach((e, i) => pdf.text(`Annexure ${i + 1}: ${ascii(e.label)} (${ascii(e.name)})`));
  pdf.end();
  return done;
}

const kindOf = (buffer) => (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? "png" : buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? "jpg" : "pdf");

/** @param {{subject: string, body: string, enclosures: {label: string, name: string, buffer: Buffer}[]}} input @returns {Promise<Buffer>} */
export async function buildBundle({ subject, body, enclosures }) {
  const out = await PdfLib.create();
  const bold = await out.embedFont(StandardFonts.HelveticaBold), plain = await out.embedFont(StandardFonts.Helvetica);
  out.setTitle(ascii(subject) || "Claim request");
  const copy = async (source) => { for (const page of await out.copyPages(source, source.getPageIndices())) out.addPage(page); };
  const caption = (page, text) => page.drawText(ascii(text), { x: 40, y: A4[1] - 36, size: 12, font: bold, color: rgb(0, 0.18, 0.43) });

  await copy(await PdfLib.load(await cover({ subject, body, enclosures })));
  for (const [i, { label, name, buffer }] of enclosures.entries()) {
    const title = `Annexure ${i + 1}: ${label}`;
    try {
      const kind = kindOf(buffer);
      if (kind === "pdf") {
        const source = await PdfLib.load(buffer);
        const page = out.addPage(A4);
        page.drawText(ascii(title), { x: 56, y: A4[1] / 2 + 10, size: 20, font: bold, color: rgb(0, 0.18, 0.43) });
        page.drawText(ascii(name), { x: 56, y: A4[1] / 2 - 14, size: 11, font: plain, color: rgb(0.3, 0.35, 0.45) });
        await copy(source);
      } else {
        const image = kind === "png" ? await out.embedPng(buffer) : await out.embedJpg(buffer);
        const page = out.addPage(A4);
        caption(page, `${title} (${name})`);
        const box = { w: A4[0] - 80, h: A4[1] - 110 };
        const scale = Math.min(box.w / image.width, box.h / image.height, 1);
        const w = image.width * scale, h = image.height * scale;
        page.drawImage(image, { x: (A4[0] - w) / 2, y: A4[1] - 60 - h, width: w, height: h });
      }
    } catch (error) {
      if (error instanceof UserError) throw error;
      throw new UserError(400, `We could not add "${name}" to the claim PDF. If it has a password, please remove it and try again.`);
    }
    if (out.getPageCount() > MAX_BUNDLE_PAGES) throw new UserError(400, "These documents are too long to put in one PDF.");
  }
  return Buffer.from(await out.save());
}
