import path from "node:path";
import multer from "multer";
import { UserError } from "./errors.js";

export const MAX_DOCUMENTS = 12;
const MAX_MB = 15;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPG = Buffer.from([0xff, 0xd8, 0xff]);

// Uploads stay in memory. They are never written to disk.
const uploader = (fieldSize) => multer({
  storage: multer.memoryStorage(),
  defParamCharset: "utf8", // so Hindi and Kannada file names arrive intact
  limits: { fileSize: MAX_MB * 1024 * 1024, files: MAX_DOCUMENTS + 1, fields: 10, fieldSize, parts: 30 },
});
const upload = uploader(1000);

/** Express middleware that turns multer's errors into plain sentences. */
function receive(fields, from = upload) {
  const parse = from.fields(fields);
  return (req, res, next) => parse(req, res, (error) => next(error && plainError(error)));
}

export const policyUpload = receive([{ name: "policy", maxCount: 1 }]);
export const letterUpload = receive([{ name: "letter", maxCount: 1 }]);
// The edited letter travels with the documents when the claim PDF is built.
export const bundleUpload = receive([{ name: "documents", maxCount: MAX_DOCUMENTS }], uploader(8000));
export const claimUpload = receive([{ name: "policy", maxCount: 1 }, { name: "documents", maxCount: MAX_DOCUMENTS }]);

function plainError(error) {
  if (error.code === "LIMIT_FILE_SIZE") return new UserError(413, `Each file can be up to ${MAX_MB} MB. Please upload a smaller file.`);
  if (error.code === "LIMIT_FILE_COUNT" || (error.code === "LIMIT_UNEXPECTED_FILE" && error.field === "documents")) {
    return new UserError(400, `You can upload up to ${MAX_DOCUMENTS} documents at a time.`);
  }
  if (error.code === "LIMIT_UNEXPECTED_FILE") return new UserError(400, "Please upload one policy file, and bills as documents.");
  return new UserError(400, "The upload did not arrive correctly. Please try again.");
}

/** What the bytes say the file is, whatever its name claims. */
function kindOf(buffer) {
  if (buffer.subarray(0, 1024).includes("%PDF-")) return "pdf";
  if (buffer.subarray(0, 8).equals(PNG) || buffer.subarray(0, 3).equals(JPG)) return "photo";
  return null;
}

const KIND_OF_EXTENSION = { ".pdf": "pdf", ".png": "photo", ".jpg": "photo", ".jpeg": "photo" };

/** Check one uploaded file and return it as `{ name, buffer }`. The name is only ever shown, never used as a path. */
function checkedFile({ originalname, buffer }, kinds, allowed) {
  const extension = path.extname(originalname).toLowerCase();
  const name = cleanName(originalname, extension);
  const kind = kindOf(buffer);
  if (!buffer.length) throw new UserError(400, `"${name}" is empty. Please choose the file again.`);
  if (!kind || !kinds.includes(kind) || KIND_OF_EXTENSION[extension] !== kind) {
    throw new UserError(400, `"${name}" is not a ${allowed} file. Please upload a ${allowed}.`);
  }
  return { name, buffer };
}

function cleanName(original, extension) {
  const base = path.basename(original.replaceAll("\\", "/"), path.extname(original));
  const safe = base.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 100).toWellFormed();
  return (safe || "file") + extension.slice(0, 10);
}

export const policyFile = (file) => checkedFile(file, ["pdf"], "PDF");
export const letterFile = (file) => checkedFile(file, ["pdf"], "PDF");

/** Two files with the same name get "(2)" so the findings can tell them apart. */
export function documentFiles(files) {
  const used = new Set();
  return files.map((file) => {
    const checked = checkedFile(file, ["pdf", "photo"], "PDF, PNG or JPG");
    const { name: stem, ext } = path.parse(checked.name);
    for (let n = 2; used.has(checked.name.toLowerCase()); n++) checked.name = `${stem} (${n})${ext}`;
    used.add(checked.name.toLowerCase());
    return checked;
  });
}
