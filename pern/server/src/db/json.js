/** JSON for a jsonb column. PostgreSQL refuses NUL characters and broken emoji halves, which bad PDFs do contain. */
export const toJson = (value) =>
  JSON.stringify(value, (_key, v) => (typeof v === "string" ? v.replaceAll("\0", "").toWellFormed() : v));
