import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import PDFDocument from "pdfkit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { classify, parseDmy, parseDocument, parseRoomLine } from "../src/engine/documents.js";
import { extractPdf } from "../src/engine/pdf.js";
import { detect, SAMPLE_PAYMENTS } from "../src/engine/trigger.js";

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8"));
const sample = (name) => readFileSync(new URL(`../../../sample_data/${name}`, import.meta.url));
const texts = fixture("texts.json"), parsed = fixture("parsed_documents.json");
const OCR = 60_000;

function makePdf(draw, options = {}) {
  return new Promise((resolve) => {
    const pdf = new PDFDocument({ size: "A4", margin: 50, ...options });
    const chunks = [];
    pdf.on("data", (c) => chunks.push(c)).on("end", () => resolve(Buffer.concat(chunks)));
    draw(pdf);
    pdf.end();
  });
}

/** A picture of some printed lines, as a canvas. */
function photo(lines, colour = "#000000") {
  const canvas = createCanvas(1240, 120 + lines.length * 60), ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = colour;
  ctx.font = "32px Arial";
  lines.forEach((line, i) => ctx.fillText(line, 80, 100 + i * 60));
  return canvas;
}
const RECEIPT = ["PAYMENT RECEIPT", "Paid to: City Care Hospital", "Patient Name: Ramesh Kumar", "Date: 12/12/2026", "Amount: Rs 57,250"];

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("text of the sample files", () => {
  for (const [name, want] of Object.entries(texts).filter(([, t]) => t.pages)) {
    it(`${name}: same pages as pdfplumber`, async () => expect(await extractPdf(sample(name))).toEqual(want.pages));
  }
  it("every document fixture has a sample file and the other way round", () => {
    const files = ["with_issues", "fixed", "realistic"].flatMap((s) =>
      readdirSync(new URL(`../../../sample_data/${s}`, import.meta.url)).map((f) => `${s}/${f}`));
    expect(Object.keys(parsed).sort()).toEqual(files.sort());
  });
  for (const [name, want] of Object.entries(parsed)) {
    it(`${name}: same text and fields as Python`, async () => {
      const doc = await parseDocument(name.split("/")[1], sample(name));
      expect(doc.text).toBe(texts[name].text);
      expect(doc).toStrictEqual(want);
    }, OCR);
  }
});

describe("other PDFs", () => {
  it("orders by position, not by drawing order, and separates columns", async () => {
    const pdf = await makePdf((p) => {
      p.fontSize(10).text("24,000", 400, 101).text("Total", 60, 140).text("Room Rent", 60, 100).text("57,250", 400, 140);
    });
    expect(await extractPdf(pdf)).toEqual(["Room Rent 24,000\nTotal 57,250"]);
  });
  it("follows letter spacing, word spacing and scaled text", async () => {
    const pdf = await makePdf((p) => {
      p.fontSize(10).text("Wide letters", 60, 60, { characterSpacing: 1.5 }).text("Wide words here", 60, 90, { wordSpacing: 12 });
      p.save().scale(2).text("Scaled", 30, 70).text("text", 90, 70).restore();
      p.text("stretched", 60, 200, { horizontalScaling: 150 });
    });
    expect(await extractPdf(pdf)).toEqual(["Wide letters\nWide words here\nScaled text\nstretched"]);
  });
  it("lines up print of different fonts and sizes on one line, as pdfplumber does", async () => {
    const pdf = await makePdf((p) => {
      p.font("Helvetica").fontSize(9).text("small", 60, 100, { baseline: "alphabetic" })
        .font("Times-Roman").fontSize(12).text("times", 220, 100, { baseline: "alphabetic" })
        .font("Helvetica-Bold").fontSize(16).text("LARGE", 120, 100, { baseline: "alphabetic" });
    });
    expect(await extractPdf(pdf)).toEqual(["LARGE\nsmall times"]);       // what pdfplumber gives for the same page
  });
  it("keeps pages apart and gives an empty text for an empty page", async () => {
    const pdf = await makePdf((p) => { p.text("One"); p.addPage(); p.addPage(); p.text("Three"); });
    expect(await extractPdf(pdf)).toEqual(["One", "", "Three"]);
  });
  it("leaves the caller's buffer usable", async () => {
    const buffer = sample("fixed/payment_receipt.pdf"), size = buffer.length;
    await extractPdf(buffer);
    expect(buffer.length).toBe(size);
    expect(await extractPdf(buffer)).toHaveLength(1);
  });
  it("explains a damaged or a password protected file in plain words", async () => {
    await expect(parseDocument("x.pdf", Buffer.from("not a pdf"))).rejects.toMatchObject({ status: 400, message: /could not be opened/ });
    const locked = await makePdf((p) => p.text("secret"), { userPassword: "abc" });
    await expect(parseDocument("x.pdf", locked)).rejects.toMatchObject({ status: 400, message: /password protected/ });
  });
});

describe("photos and scans", () => {
  it("reads a scanned PDF by rendering it", async () => {
    const png = photo(RECEIPT).toBuffer("image/png");
    const doc = await parseDocument("scan.PDF", await makePdf((p) => p.image(png, 0, 0, { width: 595 })));
    expect(doc).toMatchObject({ source: "ocr", doc_type: "payment_receipt", patient: "Ramesh Kumar", total: 57250, dates: { date: "2026-12-12" } });
  }, OCR);
  it("reads a JPEG with coloured print", async () => {
    const doc = await parseDocument("photo.jpg", photo(RECEIPT, "#204080").toBuffer("image/jpeg"));
    expect(doc).toMatchObject({ source: "ocr", patient: "Ramesh Kumar", total: 57250, readable: true });
  }, OCR);
  it("marks a photo without words as unreadable", async () => {
    expect((await parseDocument("blank.png", photo([]).toBuffer("image/png"))).readable).toBe(false);
  }, OCR);
  it("explains a file that is not an image", async () => {
    await expect(parseDocument("x.png", Buffer.from("hello"))).rejects.toMatchObject({ status: 400, message: /not a photo or PDF/ });
  });
  it("leaves no temp file behind, also when Tesseract is missing, and says what to do", async () => {
    const temp = mkdtempSync(path.join(os.tmpdir(), "claim-test-"));
    try {
      for (const name of ["TEMP", "TMP", "TMPDIR"]) vi.stubEnv(name, temp);
      await parseDocument("a.png", photo(RECEIPT).toBuffer("image/png"));
      expect(readdirSync(temp)).toEqual([]);
      for (const name of ["USERPROFILE", "HOME"]) vi.stubEnv(name, temp);      // no Scoop folder here
      vi.stubEnv("PATH", temp);
      await expect(parseDocument("a.png", photo(RECEIPT).toBuffer("image/png")))
        .rejects.toMatchObject({ status: 500, message: /Tesseract OCR is not installed.*Install Tesseract/ });
      expect(readdirSync(temp)).toEqual([]);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }, OCR);
});

describe("patterns", () => {
  it("parses real dates only", () => {
    expect(["08/12/2026", "8/2/2026", "31/02/2026", "29/02/2028", "2026-12-08", "12/13/2026", "01/01/0000", ""].map(parseDmy))
      .toEqual(["2026-12-08", "2026-02-08", null, "2028-02-29", null, null, null, null]);
  });
  it("finds the room line, its days and rate", () => {
    expect(parseRoomLine([["Surgeon", 5], ["Deluxe bed charges 3 nights x Rs 5,500", 16500]]))
      .toEqual({ description: "Deluxe bed charges 3 nights x Rs 5,500", days: 3, rate: 5500, amount: 16500, quote: "Deluxe bed charges 3 nights x Rs 5,500" });
    expect(parseRoomLine([["Room", 900]])).toMatchObject({ days: null, rate: null, amount: 900 });
    expect(parseRoomLine([["Bedside monitor", 900]])).toBeNull();
  });
  it("classifies by words", () => {
    expect(classify("Rx: something")).toBe("prescription");
    expect(classify("hello")).toBe("unknown");
  });
});

describe("payment trigger", () => {
  for (const c of fixture("payments.json")) {
    it(`${c.payment.id}, opted in: ${c.opted_in}`, () => expect(detect(c.payment, c.opted_in)).toBe(c.result));
  }
  it("has the same sample payments", () => {
    expect(SAMPLE_PAYMENTS).toEqual(fixture("payments.json").filter((c) => c.opted_in).map((c) => c.payment));
  });
});
