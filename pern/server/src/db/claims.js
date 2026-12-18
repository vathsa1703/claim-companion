import { toJson } from "./json.js";

/** Expired claims are invisible at once, even before the hourly purge removes them. */
export const claimsRepository = (pool) => ({
  async create(result, policyClauses) {
    const { rows } = await pool.query(
      "INSERT INTO claims (result, policy_clauses) VALUES ($1, $2) RETURNING id, created_at, expires_at, result",
      [toJson(result), toJson(policyClauses)],
    );
    return toClaim(rows[0]);
  },

  async find(id) {
    const { rows } = await pool.query(
      "SELECT id, created_at, expires_at, result FROM claims WHERE id = $1 AND expires_at > now()", [id]);
    return rows[0] ? toClaim(rows[0]) : null;
  },

  /** What a question about the policy needs: the clauses, and the names to mask. */
  async findPolicy(id) {
    const { rows } = await pool.query(
      `SELECT policy_clauses AS clauses, result->>'patient' AS patient,
              result->'policy'->'facts'->'insured_persons' AS insured_persons
         FROM claims WHERE id = $1 AND expires_at > now()`, [id]);
    return rows[0] ?? null;
  },

  async remove(id) {
    const { rowCount } = await pool.query("DELETE FROM claims WHERE id = $1", [id]);
    return rowCount === 1;
  },

  async purgeExpired() {
    const { rowCount } = await pool.query("DELETE FROM claims WHERE expires_at <= now()");
    return rowCount;
  },
});

const toClaim = ({ id, created_at, expires_at, result }) => ({
  id, created_at: created_at.toISOString(), expires_at: expires_at.toISOString(), ...result,
});
