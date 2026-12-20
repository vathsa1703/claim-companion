/**
 * What a public deployment needs and a local run does not: an access code, a limit on requests per visitor, and a cap on live AI
 * calls per day (the model key has a small daily allowance). Everything is off unless its setting is given.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { UserError } from "./errors.js";

const COOKIE = "cc_access";
const HOUR = 60 * 60 * 1000;

export function deployConfig(env = process.env) {
  const hosts = [...(env.ALLOWED_HOSTS ?? "").split(","), env.RENDER_EXTERNAL_HOSTNAME ?? ""].map((h) => h.trim()).filter(Boolean);
  return {
    host: env.HOST || "127.0.0.1",
    port: Number(env.PORT) || 4000,
    allowedHosts: hosts,
    accessCode: env.ACCESS_CODE?.trim() || null,
    trustProxy: env.TRUST_PROXY ? Number(env.TRUST_PROXY) || true : false,
    aiDailyCap: Number(env.AI_DAILY_CAP) || 0,
  };
}

/** `chat` that refuses after `cap` calls in one (UTC) day. The caller then falls back to saved answers, as when there is no model. */
export function capCalls(chat, cap, now = () => new Date()) {
  if (!chat || !cap) return chat;
  let day = "", used = 0;
  return (...args) => {
    const today = now().toISOString().slice(0, 10);
    if (today !== day) { day = today; used = 0; }
    if (used >= cap) return Promise.reject(new Error("the daily limit on AI calls is used up"));
    used++;
    return chat(...args);
  };
}

/** At most `max` requests per visitor in `windowMs`. */
export function rateLimit({ max, windowMs = HOUR, now = Date.now }) {
  const seen = new Map();
  return (req, _res, next) => {
    const t = now();
    for (const [key, hits] of seen) if (!hits.some((h) => t - h < windowMs)) seen.delete(key);
    const hits = (seen.get(req.ip) ?? []).filter((h) => t - h < windowMs);
    if (hits.length >= max) throw new UserError(429, "Too many requests from this connection. Please wait a little and try again.");
    hits.push(t);
    seen.set(req.ip, hits);
    next();
  };
}

const cookies = (header = "") => Object.fromEntries(header.split(";").map((c) => c.trim().split(/=(.*)/s).slice(0, 2)).filter(([k]) => k));

/** Routes for the access code, and the gate that stops everything else until it is entered. */
export function accessGate(code) {
  const token = createHmac("sha256", code).update("claim-companion access").digest("hex");
  const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const ok = (req) => same(String(cookies(req.headers.cookie)[COOKIE] ?? ""), token);
  const tries = rateLimit({ max: 10, windowMs: 15 * 60 * 1000 });
  return {
    status: (req, res) => res.json({ required: true, ok: ok(req) }),
    enter: [tries, (req, res) => {
      if (!same(createHmac("sha256", code).update(String(req.body?.code ?? "")).digest("hex"),
        createHmac("sha256", code).update(code).digest("hex"))) throw new UserError(401, "That access code is not right.");
      res.cookie(COOKIE, token, { httpOnly: true, sameSite: "strict", secure: req.secure, maxAge: 12 * HOUR });
      res.json({ required: true, ok: true });
    }],
    gate: (req, _res, next) => {
      if (req.path === "/health" || req.path === "/access" || ok(req)) return next();
      throw new UserError(401, "Please enter the access code first.");
    },
  };
}
