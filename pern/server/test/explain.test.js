import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sleeps = vi.hoisted(() => []);
vi.mock("node:timers/promises", () => {
  const setTimeout = async (ms) => void sleeps.push(ms / 1000);
  return { setTimeout, default: { setTimeout } };
});
import { answer, available, cooldown, groqChat } from "../src/engine/explain.js";

const ok = (content) => () => Response.json({ choices: [{ message: { content } }] });
const fail = (status, retryAfter) => () => new Response("", { status, headers: retryAfter ? { "retry-after": retryAfter } : {} });
const down = () => { throw new TypeError("fetch failed"); };

/** Replace the network with a list of outcomes (the last one repeats). Returns the requests made. */
function replay(...outcomes) {
  const calls = [];
  vi.stubGlobal("fetch", async (url, options) => {
    calls.push({ url, ...options, json: JSON.parse(options.body) });
    return outcomes[Math.min(calls.length, outcomes.length) - 1]();
  });
  return calls;
}

beforeEach(() => {
  cooldown.reset();
  cooldown.useClock(() => Date.now());
  sleeps.length = 0;
  vi.stubEnv("GROQ_API_KEY", "test-key");
  vi.stubEnv("GROQ_MODEL", "");
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("groqChat", () => {
  it("sends the request Groq expects and trims the reply", async () => {
    const calls = replay(ok("  hello \n"));
    const messages = [{ role: "user", content: "hi" }];
    expect(await groqChat(messages, 1500)).toBe("hello");
    expect(calls[0]).toMatchObject({ url: "https://api.groq.com/openai/v1/chat/completions", method: "POST" });
    expect(calls[0].headers).toMatchObject({ Authorization: "Bearer test-key", "Content-Type": "application/json", "User-Agent": "claim-companion/1.0" });
    expect(calls[0].json).toEqual({ model: "openai/gpt-oss-120b", temperature: 0.1, max_tokens: 1500, messages });
  });

  it("reads the key and the model at call time", async () => {
    const calls = replay(ok("x"));
    vi.stubEnv("GROQ_MODEL", "other/model");
    await groqChat([]);
    expect(calls[0].json).toMatchObject({ model: "other/model", max_tokens: 300 });
    vi.stubEnv("GROQ_API_KEY", "");
    expect(available()).toBe(false);
    await expect(groqChat([])).rejects.toThrow("GROQ_API_KEY");
    expect(calls).toHaveLength(1);
  });

  it("waits once, for a short wait the server asks for, then succeeds", async () => {
    const calls = replay(fail(429, "2"), ok("hello"));
    expect(await groqChat([])).toBe("hello");
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([2.5]);
  });

  it("waits 5 s when the server names no time, and never a negative time", async () => {
    replay(fail(429), ok("a"));
    await groqChat([]);
    replay(fail(429, "-30"), ok("b"));
    await groqChat([]);
    expect(sleeps).toEqual([5, 0.5]);
  });

  it.each([["a long wait (daily limit)", fail(429, "3600"), "429"], ["a wait just over the limit", fail(429, "6"), "429"], ["401", fail(401), "401"], ["404", fail(404), "404"],
    ["500 with retry-after", fail(500, "1"), "500"], ["a network error", down, "fetch failed"]])(
    "gives up at once on %s", async (_, outcome, message) => {
      const calls = replay(outcome);
      await expect(groqChat([])).rejects.toThrow(message);
      expect(calls).toHaveLength(1);
      expect(sleeps).toEqual([]);
    });

  it("gives up after one retry", async () => {
    const calls = replay(fail(429, "1"));
    await expect(groqChat([])).rejects.toThrow("429");
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([1.5]);
  });

  it("pauses for a minute after a real failure, so the next screen does not wait again", async () => {
    let now = 1_000_000;
    cooldown.useClock(() => now);
    const calls = replay(down);
    await expect(groqChat([])).rejects.toThrow("fetch failed");
    await expect(groqChat([])).rejects.toThrow("paused");
    expect(calls).toHaveLength(1);                       // the second call never touched the network
    now += 61_000;
    replay(ok("back"));
    expect(await groqChat([])).toBe("back");
  });

  it("does not pause after a wrong key or model (401, 403, 404), and a success clears the pause", async () => {
    const calls = replay(fail(401));
    await expect(groqChat([])).rejects.toThrow("401");
    await expect(groqChat([])).rejects.toThrow("401");
    expect(calls).toHaveLength(2);
    replay(fail(500));
    await expect(groqChat([])).rejects.toThrow("500");
    await expect(groqChat([])).rejects.toThrow("paused");
  });
});

describe("answer", () => {
  const clauses = [
    { cid: "4.1", section: "How to claim", text: "Claims for Ramesh Kumar under policy SCP-2026-778812 must be lodged within 45 days." },
    { cid: "4.2", section: "How to claim", text: "Send the bills." },
  ];
  const QUOTED = `From clause [4.1]: ${clauses[0].text}`;
  const ask = (options) => answer({ question: "Can Ramesh Kumar claim? call 9876543210", clauses, names: ["Ramesh Kumar"], ...options });

  it("masks the question and the clauses, and restores the reply", async () => {
    const calls = replay(ok("Ok for [NAME_1]."));
    expect(await ask({ language: "Hindi" })).toEqual({ text: "Ok for Ramesh Kumar.", used_ai: true });
    expect(calls[0].body).not.toMatch(/Ramesh|Kumar|SCP-2026-778812|9876543210/);
    const [system, user] = calls[0].json.messages;
    expect(system.role).toBe("system");
    expect(user.content).toBe("Clauses:\n[4.1] Claims for [NAME_1] under policy [ID_1] must be lodged within 45 days.\n[4.2] Send the bills.\n\n" +
      "Question: Can [NAME_1] claim? call [PHONE_1]\nAnswer in Hindi.");
    expect(calls[0].json.max_tokens).toBe(300);
  });

  it("falls back to English for an unknown language", async () => {
    const calls = replay(ok("x"));
    await ask({ language: "constructor" });
    expect(calls[0].json.messages[1].content).toMatch(/Answer in English\.$/);
  });

  it("sends nothing when AI is off, when there is no key, or when no clause matches", async () => {
    const calls = replay(ok("x"));
    expect(await ask({ useAi: false })).toEqual({ text: QUOTED, used_ai: false });
    expect(await ask({ clauses: [] })).toEqual({ text: "Your policy wording does not seem to cover this. Please check with the insurer.", used_ai: false });
    vi.stubEnv("GROQ_API_KEY", "");
    expect(await ask({})).toEqual({ text: QUOTED, used_ai: false });
    expect(calls).toHaveLength(0);
  });

  it("quotes the clause when the model fails", async () => {
    replay(fail(401));
    expect(await ask({})).toEqual({ text: `(AI explanation unavailable: HTTPError) ${QUOTED}`, used_ai: false });
  });
});
