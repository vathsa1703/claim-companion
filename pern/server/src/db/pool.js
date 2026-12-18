import pg from "pg";

export const DEFAULT_URL = "postgres://claim@127.0.0.1:5433/claim_companion";

export function createPool(connectionString = process.env.DATABASE_URL || DEFAULT_URL) {
  const pool = new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 5000 });
  // An idle connection can drop (database restarted). The pool replaces it; without a listener Node would exit.
  pool.on("error", (error) => console.error("Database connection lost:", error.code ?? error.name));
  return pool;
}
