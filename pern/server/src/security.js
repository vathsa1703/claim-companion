import { UserError } from "./errors.js";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const DEV_CLIENT = new Set(["http://localhost:5173", "http://127.0.0.1:5173"]); // Vite, which proxies /api to us

const HEADERS = {
  "Content-Security-Policy": [
    "default-src 'self'", "img-src 'self' data: blob:", "style-src 'self' 'unsafe-inline'", "object-src 'none'",
    "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "geolocation=(), microphone=(), payment=()",
};

const hostName = (host = "") => host.replace(/:\d+$/, "").toLowerCase();

/**
 * There is no login, so any website open in the same browser could try to call this server.
 * - Host must be this computer: stops a website that points its own domain at 127.0.0.1 (DNS rebinding).
 * - Requests that change something must come from our own page. Tools such as curl send no Origin and are fine.
 */
export function security(req, res, next) {
  res.set(HEADERS);
  if (!LOCAL_HOSTS.has(hostName(req.headers.host))) throw new UserError(403, "This server only answers on this computer.");
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    const { origin } = req.headers;
    const site = req.headers["sec-fetch-site"];
    const ours = origin
      ? origin === `http://${req.headers.host}` || DEV_CLIENT.has(origin)
      : !site || site === "same-origin" || site === "none";
    if (!ours) throw new UserError(403, "This request came from another website, so it was not accepted.");
  }
  next();
}
