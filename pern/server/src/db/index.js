import { aiRunsRepository } from "./aiRuns.js";
import { claimsRepository } from "./claims.js";
import { migrate } from "./migrate.js";
import { createPool } from "./pool.js";

/** Everything the app needs from PostgreSQL. */
export function createDb(connectionString) {
  const pool = createPool(connectionString);
  return {
    pool,
    aiRuns: aiRunsRepository(pool),
    claims: claimsRepository(pool),
    migrate: () => migrate(pool),
    ping: () => pool.query("SELECT 1"),
    close: () => pool.end(),
  };
}
