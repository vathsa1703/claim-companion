import { toJson } from "./json.js";

/** Saved masked AI answers. `get` and `set` are the `cache` the engine's readers expect. */
export const aiRunsRepository = (pool) => ({
  async get(key) {
    const { rows } = await pool.query("SELECT answer FROM ai_runs WHERE key = $1", [key]);
    return rows[0]?.answer ?? null;
  },

  async set(key, kind, answer) {
    await pool.query(
      `INSERT INTO ai_runs (key, kind, answer) VALUES ($1, $2, $3)
       ON CONFLICT (key) DO UPDATE SET answer = EXCLUDED.answer, created_at = now()`,
      [key, kind, toJson(answer)],
    );
  },

  /** For seeding: keeps an answer that is already there. Returns true when a row was added. */
  async addIfMissing(key, kind, answer) {
    const { rowCount } = await pool.query(
      "INSERT INTO ai_runs (key, kind, answer) VALUES ($1, $2, $3) ON CONFLICT (key) DO NOTHING",
      [key, kind, toJson(answer)],
    );
    return rowCount === 1;
  },
});
