import { databaseUrl, start } from "../scripts/db.js";
import { createDb } from "../src/db/index.js";

const DATABASE = "claim_companion_test"; // never the real one

/**
 * A fresh, migrated schema in the test database. Each test file uses its own schema, because files run at the same time.
 * Returns null (and says why) only when PostgreSQL cannot be started on this computer.
 */
export async function testDatabase(schema) {
  try {
    await start(DATABASE);
  } catch (error) {
    console.warn(`SKIPPED: the database tests need PostgreSQL. ${error.message}`);
    return null;
  }
  const db = createDb(`${databaseUrl(DATABASE)}?options=${encodeURIComponent(`-c search_path=${schema}`)}`);
  await db.pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await db.pool.query(`CREATE SCHEMA ${schema}`);
  await db.migrate();
  return db;
}
