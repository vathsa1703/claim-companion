/** node scripts/seed.js: store the recorded AI answers for the sample files. (The server also does this when it starts.) */
import { createDb } from "../src/db/index.js";
import * as engine from "../src/realEngine.js";
import { seed } from "../src/seed.js";

const db = createDb();
try {
  await db.migrate();
  const { added, skipped } = await seed({ db, engine });
  console.log(`Saved AI answers added: ${added}.`);
  if (skipped.length) console.warn(`Could not read: ${skipped.join(", ")}`);
} catch (error) {
  console.error(`Seeding failed: ${error.message || error.code}. Is the database running? (node scripts/db.js start)`);
  process.exitCode = 1;
} finally {
  await db.close();
}
