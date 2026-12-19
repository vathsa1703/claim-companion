import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, start, status } from "../scripts/db.js";
import { createDb } from "../src/db/index.js";
import { seed } from "../src/seed.js";
import { testDatabase } from "./testDatabase.js";

const db = await testDatabase("db_test");

describe.skipIf(!db)("database (needs PostgreSQL)", () => {
  beforeEach(() => db.pool.query("TRUNCATE ai_runs, claims"));
  afterAll(() => db.close());

  const result = { patient: "Ramesh Kumar", policy: { facts: { insured_persons: ["Ramesh Kumar", "Lakshmi Kumar"] } }, score: 62 };
  const clauses = [{ cid: "3.4", section: "Cover", text: "Pharmacy bills" }];
  const expire = (id) => db.pool.query("UPDATE claims SET expires_at = now() - interval '1 second' WHERE id = $1", [id]);

  it("can be started again while it runs", async () => {
    await start("claim_companion_test");
    expect(await status()).toBe(true);
  });

  it("migrates once, also when two servers start together", async () => {
    expect(await db.migrate()).toEqual([]);
    const url = `${databaseUrl("claim_companion_test")}?options=${encodeURIComponent("-c search_path=db_test_race")}`;
    const [a, b] = [createDb(url), createDb(url)];
    try {
      await a.pool.query("DROP SCHEMA IF EXISTS db_test_race CASCADE");
      await a.pool.query("CREATE SCHEMA db_test_race");
      const applied = (await Promise.all([a.migrate(), b.migrate()])).flat();
      expect(applied).toEqual(["001_ai_runs.sql", "002_claims.sql", "003_recorded_runs.sql"]);
    } finally {
      await a.pool.query("DROP SCHEMA IF EXISTS db_test_race CASCADE");
      await Promise.all([a.close(), b.close()]);
    }
  });

  it("saves and replaces a masked AI answer", async () => {
    expect(await db.aiRuns.get("k1")).toBeNull();
    await db.aiRuns.set("k1", "policy", { policy_number: { value: "[POLICY_NO]" } });
    await db.aiRuns.set("k1", "policy", { policy_number: { value: "[POLICY_NO_2]" } });
    expect(await db.aiRuns.get("k1")).toEqual({ policy_number: { value: "[POLICY_NO_2]" } });
    await expect(db.aiRuns.set("k2", "other", {})).rejects.toThrow();
  });

  it("stores a claim for 24 hours and returns it unchanged", async () => {
    const claim = await db.claims.create(result, clauses);
    expect(claim).toMatchObject(result);
    expect(Date.parse(claim.expires_at) - Date.parse(claim.created_at)).toBe(24 * 60 * 60 * 1000);
    expect(await db.claims.find(claim.id)).toEqual(claim);
    expect(claim).not.toHaveProperty("policy_clauses");
    expect(await db.claims.findPolicy(claim.id)).toEqual(
      { clauses, patient: "Ramesh Kumar", insured_persons: ["Ramesh Kumar", "Lakshmi Kumar"] });
  });

  it("stores text with characters PostgreSQL refuses", async () => {
    const claim = await db.claims.create({ ...result, quote: "a\0b \ud800 '; DROP TABLE claims; --" }, []);
    expect((await db.claims.find(claim.id)).quote).toBe("ab \ufffd '; DROP TABLE claims; --");
  });

  it("hides an expired claim at once and purges only expired ones", async () => {
    const [old, current] = [await db.claims.create(result, clauses), await db.claims.create(result, clauses)];
    await expire(old.id);
    expect(await db.claims.find(old.id)).toBeNull();
    expect(await db.claims.findPolicy(old.id)).toBeNull();
    expect(await db.claims.purgeExpired()).toBe(1);
    expect(await db.claims.find(current.id)).not.toBeNull();
  });

  it("deletes a claim", async () => {
    const { id } = await db.claims.create(result, clauses);
    expect(await db.claims.remove(id)).toBe(true);
    expect(await db.claims.remove(id)).toBe(false);
    const { rows } = await db.pool.query("SELECT count(*)::int AS n FROM claims");
    expect(rows[0].n).toBe(0);
  });

  it("seeds the recorded answers under keys from the engine's own text, and can be repeated", async () => {
    const engine = {
      extractPdf: async (buffer) => [`page ${buffer.length}`, "end"],
      parseDocument: async (name, buffer) => {
        if (name === "chemist_bill_photo.png") throw Object.assign(new Error("secret text"), { code: "ENOENT" });
        return { text: `${name} ${buffer.length}` };
      },
      policyCacheKey: (text) => `policy:${text}`,
      documentCacheKey: (text) => `document:${text}`,
    };
    const first = await seed({ db, engine });
    expect(first.added).toBeGreaterThan(8);
    expect(first.skipped).toEqual(["realistic/chemist_bill_photo.png (ENOENT)"]);
    const { rows } = await db.pool.query("SELECT key, kind FROM ai_runs WHERE kind = 'policy'");
    expect(rows).toHaveLength(2);
    expect(rows[0].key).toMatch(/^policy:page \d+\nend$/);

    const recorded = await db.aiRuns.get(rows[0].key);
    await db.aiRuns.set(rows[0].key, "policy", { newer: true });
    expect(await db.aiRuns.get(rows[0].key)).toEqual(recorded);      // a live answer never overwrites a recorded one
    expect((await seed({ db, engine })).added).toBe(0);

    await db.pool.query("UPDATE ai_runs SET answer = '{}' WHERE key = $1", [rows[0].key]);   // damaged some other way
    expect((await seed({ db, engine })).added).toBe(1);               // the seed puts it back
    expect(await db.aiRuns.get(rows[0].key)).toEqual(recorded);
  });
});
