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
       ON CONFLICT (key) DO UPDATE SET answer = EXCLUDED.answer, created_at = now() WHERE NOT ai_runs.recorded`,
      [key, kind, toJson(answer)],
    );
  },

  /** For seeding: stores the recorded answer for a sample file and protects it. A damaged or replaced answer is put back.
   *  Returns true when a row was added or changed. */
  async restore(key, kind, answer) {
    const { rowCount } = await pool.query(
      `INSERT INTO ai_runs (key, kind, answer, recorded) VALUES ($1, $2, $3, true)
       ON CONFLICT (key) DO UPDATE SET answer = EXCLUDED.answer, recorded = true, created_at = now()
       WHERE ai_runs.answer IS DISTINCT FROM EXCLUDED.answer OR NOT ai_runs.recorded`,
      [key, kind, toJson(answer)],
    );
    return rowCount === 1;
  },
});
