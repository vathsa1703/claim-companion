/**
 * The project's own PostgreSQL server, for development on this computer.
 *
 *   node scripts/db.js start | stop | status
 *
 * It only ever touches the cluster in pern/.pgdata (port 5433, this computer only, no password).
 * Any other PostgreSQL on the machine is left alone.
 */
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";

export const PORT = 5433;
export const USER = "claim";
export const DATABASE = "claim_companion";
export const DATA_DIR = fileURLToPath(new URL("../../.pgdata", import.meta.url));
const LOG_FILE = path.join(DATA_DIR, "server.log");
const SETTINGS_FILE = path.join(DATA_DIR, "claim-companion.conf"); // written last, so it also marks a finished setup
const WAIT_MS = 60_000;
const SETTINGS = `listen_addresses = '127.0.0.1'
port = ${PORT}
unix_socket_directories = ''
# Keep row contents and statements out of the log: they can hold names and bill details.
log_error_verbosity = terse
log_min_error_statement = panic
`;

export const databaseUrl = (database = DATABASE) => `postgres://${USER}@127.0.0.1:${PORT}/${database}`;

/** PATH first, then the place where Scoop installs PostgreSQL. */
function binary(name) {
  const file = process.platform === "win32" ? `${name}.exe` : name;
  const folders = [...(process.env.PATH ?? "").split(path.delimiter), path.join(os.homedir(), "scoop/apps/postgresql/current/bin")];
  const found = folders.filter(Boolean).map((dir) => path.join(dir, file)).find(existsSync);
  if (!found) throw new Error(`PostgreSQL is not installed: ${file} was not found. Install it with "scoop install postgresql".`);
  return found;
}

/**
 * Run a PostgreSQL tool and return its exit code.
 * stdio is ignored because the database server inherits these handles and would keep the calling terminal
 * (or pipe) open for as long as it runs. `detached` keeps Ctrl+C in this terminal from stopping the database.
 */
function run(name, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary(name), args, { stdio: "ignore", windowsHide: true, detached: true });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

async function query(database, sql) {
  const client = new pg.Client({ connectionString: databaseUrl(database), connectionTimeoutMillis: 3000 });
  client.on("error", () => {});
  try {
    await client.connect();
    return (await client.query(sql)).rows;
  } finally {
    await client.end().catch(() => {});
  }
}

const samePath = (a, b) => {
  const real = (p) => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };
  const [x, y] = [real(a), real(b)];
  return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y;
};

/** True when OUR cluster answers; false when nothing answers yet; throws when another server has the port. */
async function answers() {
  let rows;
  try {
    rows = await query("postgres", "SHOW data_directory");
  } catch (error) {
    if (["28P01", "28000", "3D000"].includes(error.code)) throw portTaken();
    return false;
  }
  if (!samePath(rows[0].data_directory, DATA_DIR)) throw portTaken();
  return true;
}

const portTaken = () => new Error(`Port ${PORT} is already used by another program, so the project's database cannot start.`);

const portOpen = () => new Promise((resolve) => {
  const socket = net.connect({ host: "127.0.0.1", port: PORT });
  const done = (open) => { socket.destroy(); resolve(open); };
  socket.setTimeout(2000, () => done(false));
  socket.on("connect", () => done(true)).on("error", () => done(false));
});

async function waitFor(condition, message) {
  for (const end = Date.now() + WAIT_MS; Date.now() < end; await sleep(250)) if (await condition()) return;
  throw new Error(message);
}

async function createCluster() {
  const empty = !existsSync(DATA_DIR) || readdirSync(DATA_DIR).length === 0;
  if (empty) {
    const code = await run("initdb", ["-D", DATA_DIR, "-U", USER, "-A", "trust", "-E", "UTF8", "--locale=C"]);
    if (code === 0) {
      appendFileSync(path.join(DATA_DIR, "postgresql.conf"), "\ninclude 'claim-companion.conf'\n");
      writeFileSync(SETTINGS_FILE, SETTINGS);
      return;
    }
  }
  // Either another terminal is creating it right now, or an earlier attempt was cut off.
  await waitFor(() => existsSync(SETTINGS_FILE),
    `The database folder was not set up completely. Delete ${DATA_DIR} and run "node scripts/db.js start" again.`);
}

const isRunning = async () => existsSync(SETTINGS_FILE) && (await run("pg_ctl", ["status", "-D", DATA_DIR])) === 0;

async function createDatabase(name) {
  if (!/^[a-z_]+$/.test(name)) throw new Error("A database name may only use a-z and _.");
  const found = await query("postgres", `SELECT 1 FROM pg_database WHERE datname = '${name}'`);
  if (found.length) return;
  try {
    await query("postgres", `CREATE DATABASE ${name}`);
  } catch (error) {
    if (!["42P04", "23505"].includes(error.code)) throw error; // another process created it a moment ago
  }
}

/** Create the cluster if needed, start it if needed, make sure `database` exists. Safe to call again. */
export async function start(database = DATABASE) {
  if (!(await answers())) {
    if (!existsSync(SETTINGS_FILE)) await createCluster();
    if (!(await isRunning()) && (await portOpen()) && !(await answers())) throw portTaken();
    // A non-zero exit can mean that another terminal started it first, so readiness decides, not the exit code.
    const code = await run("pg_ctl", ["start", "-D", DATA_DIR, "-l", LOG_FILE, "-w", "-t", "60"]);
    if (code !== 0 && !(await isRunning())) throw new Error(`PostgreSQL did not start. See ${LOG_FILE}`);
    await waitFor(answers, `PostgreSQL did not become ready. See ${LOG_FILE}`);
  }
  await createDatabase(database);
}

/** Returns false when it was not running. */
export async function stop() {
  if (!(await isRunning())) return false;
  if ((await run("pg_ctl", ["stop", "-D", DATA_DIR, "-m", "fast", "-w"])) !== 0) throw new Error("PostgreSQL did not stop.");
  return true;
}

export async function status() {
  return (await isRunning()) && (await answers());
}

async function main(command) {
  if (command === "start") {
    await start();
    console.log(`PostgreSQL is running: ${databaseUrl()}`);
  } else if (command === "stop") {
    console.log((await stop()) ? "PostgreSQL stopped." : "PostgreSQL was not running.");
  } else if (command === "status") {
    const up = await status();
    console.log(up ? `PostgreSQL is running: ${databaseUrl()}` : "PostgreSQL is not running.");
    process.exitCode = up ? 0 : 3;
  } else {
    console.error("Use: node scripts/db.js start | stop | status");
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv[2]).catch((error) => { console.error(error.message); process.exitCode = 1; });
}
