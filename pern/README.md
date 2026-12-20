# Claim Companion: PERN version

PostgreSQL, Express, React and Node, in plain JavaScript. It does what the Python app one folder up does, with a payments-app style interface. The product itself, its accuracy figures and its limits are described in the [main README](../README.md).

> Concept for Paytm. Not an official Paytm product. All sample data is fictional.

## Run it
You need Node 22 or newer, PostgreSQL and Tesseract OCR. On Windows without admin rights: `scoop install nodejs postgresql tesseract tesseract-languages`.

```bash
cd pern
npm run setup     # once: installs the packages
npm start         # http://127.0.0.1:4000
```

`npm start` also starts the project's own PostgreSQL (in `pern/.pgdata`, port 5433), creates the tables, loads the recorded AI runs and builds the React app. To use another database, set `DATABASE_URL`.

| Command | What it does |
|---|---|
| `npm start` | The built app on port 4000. Use this for the demo. |
| `npm run dev` | Live reload on http://127.0.0.1:5173 |
| `npm test` | All server and client tests. They never call the AI. |
| `node server/scripts/db.js stop` | Stops the project's database |

**AI key:** put `GROQ_API_KEY=...` in `claim-companion/.env` (one folder up; it is gitignored). Without a key, the samples use recorded AI runs and the app says so.

## Where things are
| Folder | What is in it |
|---|---|
| `client/src/screens/` | One file per screen: Payment, Policy, Terms, Documents, Reading, Checklist, Packet, Letter |
| `client/src/App.jsx` | The user's choices and the flow between screens |
| `client/src/api.js` | Every call to the server |
| `server/src/app.js` | The HTTP endpoints |
| `server/src/claims.js` | Runs one claim: policy, documents, checks, score |
| `server/src/engine/` | The product logic. No web or database code. |
| `server/src/db/` | SQL migrations and queries |
| `fixtures/` | What the Python app answers, recorded as test data |
| `CONTRACT.md` | The data shapes and the API |

**One claim, step by step:** the React app posts the choices and files to `POST /api/claims`. The server extracts the text (`pdf.js`), hides personal details (`redact.js`), asks the model, and checks every value it returns against the text (`aiPolicy.js`, `aiDocument.js`). Only checked values reach `checks.js`. The result is saved and sent back.

## How we know it matches the Python app
`fixtures/generate.py` records the Python engine's answers: text extraction, name masking, policy reading, right and wrong model answers, and 36 whole claims. The JavaScript tests compare against them. After changing the Python engine, run `python pern/fixtures/generate.py` from the `claim-companion` folder and then `npm test`.

## What is stored
- **Never:** uploaded files and their text. A photo is written to a temporary file for Tesseract and deleted at once.
- **For 24 hours:** the claim result, including the patient's name and short quotes, so the packet and questions work. "Delete my data" removes it sooner.
- **Kept:** the AI's answers for the sample files only, with personal details masked. Answers about a file a person uploaded stay in memory for a few minutes and are never written to the database.

There is no login. Run locally, the server only accepts connections from the same computer. It is a prototype: do not use real patient data with it. The deployed demo below adds limits and uses fictional data only.

## Deploying to Render

`render.yaml` (repository root) describes a web service built from `pern/Dockerfile` plus a free Postgres database.

1. On render.com: **New > Blueprint**, choose this repository and the `pern-main` branch.
2. Render asks for `GROQ_API_KEY` (use a separate key with a small allowance). To require an access code, add an `ACCESS_CODE` variable in the dashboard; without it the page is open.
3. Open the service URL. The first start runs the migrations and stores the recorded AI answers.

What a deployment adds over a local run (all off unless its setting is given): an access code, a limit of requests per visitor,
a daily cap on live AI calls (`AI_DAILY_CAP`; after that the saved answers are used), a banner saying the data is fictional, and
`HOST`/`ALLOWED_HOSTS`/`TRUST_PROXY` so the server answers on its public address. Files are never stored.
The free plan sleeps after a quiet period, so the first request can take about a minute; open the page before presenting.
