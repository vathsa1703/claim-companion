/** node scripts/migrate.js: bring the database tables up to date. (The server also does this when it starts.) */
import { createDb } from "../src/db/index.js";

const db = createDb();
try {
  const applied = await db.migrate();
  console.log(applied.length ? `Applied: ${applied.join(", ")}` : "The database is up to date.");
} catch (error) {
  console.error(`Migration failed: ${error.message || error.code}. Is the database running? (node scripts/db.js start)`);
  process.exitCode = 1;
} finally {
  await db.close();
}
