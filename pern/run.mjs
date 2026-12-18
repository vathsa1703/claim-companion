/** One command for the whole app.
 *    npm start        database + built client + API on http://127.0.0.1:4000   (use this for the demo)
 *    npm run dev      database + API + Vite with live reload on http://127.0.0.1:5173
 *    npm test         all server and client tests, side by side                                          */
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const server = path.join(here, "server");
const client = path.join(here, "client");
const vite = path.join(client, "node_modules", "vite", "bin", "vite.js");
const vitest = (dir) => path.join(dir, "node_modules", "vitest", "vitest.mjs");
const ENV = "--env-file-if-exists=../../.env";

function must(args, cwd) {
  const r = spawnSync(process.execPath, args, { cwd, stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

/** Run several node processes; when one ends, stop the others and exit with its code. */
function together(commands) {
  const children = commands.map(([args, cwd]) => spawn(process.execPath, args, { cwd, stdio: "inherit" }));
  for (const c of children) c.on("exit", (code) => { children.forEach((x) => x.kill()); process.exit(code ?? 0); });
}

const mode = process.argv[2] ?? "start";
if (mode === "test") {
  must(["scripts/db.js", "start"], server);
  const runs = [server, client].map((dir) => new Promise((done) =>
    spawn(process.execPath, [vitest(dir), "run"], { cwd: dir, stdio: "inherit" }).on("exit", done)));
  process.exit((await Promise.all(runs)).some((code) => code !== 0) ? 1 : 0);
} else if (mode === "dev") {
  must(["scripts/db.js", "start"], server);
  together([[["--watch", ENV, "src/index.js"], server], [[vite], client]]);
} else {
  must(["scripts/db.js", "start"], server);
  must([vite, "build", "--logLevel", "warn"], client);
  together([[[ENV, "src/index.js"], server]]);
}
