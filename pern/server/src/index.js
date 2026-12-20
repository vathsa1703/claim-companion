import { createApp } from "./app.js";
import { capCalls, deployConfig } from "./deploy.js";
import { createDb } from "./db/index.js";
import * as engine from "./realEngine.js";
import { seed } from "./seed.js";

// Local runs answer on this computer only (there is no login). A deployment sets HOST, ALLOWED_HOSTS and ACCESS_CODE: see deploy.js.
const config = deployConfig();
const { host: HOST, port: PORT } = config;
const HOUR = 60 * 60 * 1000;

const db = createDb();

async function prepareDatabase() {
  try {
    await db.migrate();
  } catch (error) {
    throw new Error(`The database could not be prepared (${error.code ?? error.name}). Start it first: node scripts/db.js start`);
  }
  const { skipped } = await seed({ db, engine });
  if (skipped.length) console.warn(`No saved AI answer for: ${skipped.join(", ")}`);
  await db.claims.purgeExpired();
}

function listen(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(PORT, HOST);
    server.once("listening", () => resolve(server));
    server.once("error", (error) =>
      reject(error.code === "EADDRINUSE" ? new Error(`Port ${PORT} is already in use. Is the server already running?`) : error));
  });
}

try {
  await prepareDatabase();
  const chat = capCalls(engine.available() ? engine.groqChat : null, config.aiDailyCap);
  const server = await listen(createApp({ db, engine, chat, deploy: config }));
  console.log(`Claim Companion: http://${HOST}:${PORT} (AI reading: ${chat ? "live" : "saved runs only"})`);

  const purge = setInterval(() => {
    db.claims.purgeExpired().catch((error) => console.error("Expired claims were not removed:", error.code ?? error.name));
  }, HOUR);

  let stopping = false;
  const shutDown = () => {
    if (stopping) return;
    stopping = true;
    clearInterval(purge);
    setTimeout(() => process.exit(1), 10_000).unref(); // do not wait forever for a slow request
    server.close(async () => {
      await db.close();
      process.exit(0);
    });
    server.closeIdleConnections();
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK"]) process.on(signal, shutDown);
} catch (error) {
  console.error(error.message);
  await db.close();
  process.exitCode = 1;
}
