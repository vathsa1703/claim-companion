import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { capCalls, deployConfig, rateLimit } from "../src/deploy.js";

const db = { ping: async () => {} };
const engine = { SAMPLE_PAYMENTS: [] };
const HOST = "demo.onrender.com";
const deployed = (over = {}) => createApp({ db, engine, clientDir: "none", deploy: { allowedHosts: [HOST], accessCode: "letmein", trustProxy: 1, ...over } });

describe("deployConfig", () => {
  it("stays local unless told otherwise", () => {
    expect(deployConfig({})).toMatchObject({ host: "127.0.0.1", port: 4000, allowedHosts: [], accessCode: null, trustProxy: false, aiDailyCap: 0 });
  });
  it("reads a deployment's settings, including Render's own host name", () => {
    const c = deployConfig({ HOST: "0.0.0.0", PORT: "10000", ALLOWED_HOSTS: "a.example, b.example", RENDER_EXTERNAL_HOSTNAME: HOST,
      ACCESS_CODE: " abc ", TRUST_PROXY: "1", AI_DAILY_CAP: "60" });
    expect(c).toEqual({ host: "0.0.0.0", port: 10000, allowedHosts: ["a.example", "b.example", HOST], accessCode: "abc", trustProxy: 1, aiDailyCap: 60 });
  });
});

describe("a deployed app", () => {
  it("keeps the app behind the access code, and tells the page whether it is needed", async () => {
    const app = deployed();
    expect((await request(app).get("/api/access").set("Host", HOST)).body).toEqual({ required: true, ok: false });
    const res = await request(app).get("/api/options").set("Host", HOST);
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/access code/);
  });
  it("lets the hosting platform's health check through by any address", async () => {
    const res = await request(deployed()).get("/api/health").set("Host", "10.0.0.7:10000");
    expect(res.status).toBe(200);
  });
  it("refuses a wrong code and accepts the right one, then remembers it in a cookie only the page can send", async () => {
    const app = deployed();
    const post = (code) => request(app).post("/api/access").set("Host", HOST).set("Origin", `https://${HOST}`).set("X-Forwarded-Proto", "https").send({ code });
    expect((await post("nope")).status).toBe(401);
    const right = await post("letmein");
    expect(right.status).toBe(200);
    const cookie = right.headers["set-cookie"][0];
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Secure/i);
    const options = await request(app).get("/api/options").set("Host", HOST).set("Cookie", cookie.split(";")[0]);
    expect(options.status).toBe(200);
    expect(options.body.public).toBe(true);
    expect((await request(app).get("/api/access").set("Host", HOST).set("Cookie", cookie.split(";")[0])).body.ok).toBe(true);
  });
  it("rejects a cookie that is not the one it issued", async () => {
    const res = await request(deployed()).get("/api/options").set("Host", HOST).set("Cookie", "cc_access=abc");
    expect(res.status).toBe(401);
  });
  it("only answers on its own host, and accepts its own https page as the origin", async () => {
    const app = deployed({ accessCode: null });
    expect((await request(app).get("/api/options").set("Host", "evil.example")).status).toBe(403);
    expect((await request(app).get("/api/options").set("Host", HOST)).status).toBe(200);
    const other = await request(app).post("/api/ask").set("Host", HOST).set("Origin", "https://evil.example").send({});
    expect(other.status).toBe(403);
  });
  it("brute-forcing the code is slowed down", async () => {
    const app = deployed();
    let last;
    for (let i = 0; i < 11; i++) last = await request(app).post("/api/access").set("Host", HOST).set("Origin", `https://${HOST}`).send({ code: "x" + i });
    expect(last.status).toBe(429);
  });
  it("limits requests that cost something, per visitor", async () => {
    const app = deployed({ accessCode: null, requestsPerHour: 2 });
    const ask = () => request(app).post("/api/ask").set("Host", HOST).set("Origin", `https://${HOST}`).send({});
    expect((await ask()).status).toBe(400);
    expect((await ask()).status).toBe(400);
    expect((await ask()).status).toBe(429);
  });
  it("shows nothing public about a local run", async () => {
    const res = await request(createApp({ db, engine, clientDir: "none" })).get("/api/options");
    expect(res.body.public).toBe(false);
  });
});

describe("rateLimit and capCalls", () => {
  it("forgets a visitor after the window", () => {
    let t = 0;
    const limit = rateLimit({ max: 1, windowMs: 1000, now: () => t });
    const next = vi.fn();
    limit({ ip: "a" }, {}, next);
    expect(() => limit({ ip: "a" }, {}, next)).toThrow(/Too many/);
    t = 1001;
    limit({ ip: "a" }, {}, next);
    expect(next).toHaveBeenCalledTimes(2);
  });
  it("stops calling the model after the daily cap, and starts again the next day", async () => {
    let day = new Date("2026-12-20T10:00:00Z");
    const chat = vi.fn(async () => "ok");
    const capped = capCalls(chat, 2, () => day);
    await capped(); await capped();
    await expect(capped()).rejects.toThrow(/daily limit/);
    expect(chat).toHaveBeenCalledTimes(2);
    day = new Date("2026-12-21T00:01:00Z");
    expect(await capped()).toBe("ok");
  });
  it("leaves the model alone when there is no cap or no model", () => {
    const chat = () => {};
    expect(capCalls(chat, 0)).toBe(chat);
    expect(capCalls(null, 5)).toBeNull();
  });
});
