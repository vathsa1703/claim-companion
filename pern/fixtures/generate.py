"""Record what the Python engine does, so the JavaScript port can be tested against it ("golden" files).

    python pern/fixtures/generate.py        (from the claim-companion folder; offline, no model calls)
"""
import copy, dataclasses, datetime, difflib, hashlib, importlib.util, json, os, random, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(__file__).resolve().parent
sys.path[:0] = [str(ROOT), str(ROOT / "tests")]
os.environ["GROQ_API_KEY"] = ""
import pdfplumber                                                                     # noqa: E402
from claim_companion import ai_document, ai_policy, checks, trigger                   # noqa: E402
from claim_companion.documents import parse_document                                  # noqa: E402
from claim_companion.policy import PolicyIndex, extract_facts, load_policy, parse_clauses   # noqa: E402
from claim_companion.redact import Redactor                                           # noqa: E402


def load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    return m


ev_pol = load(ROOT / "scripts" / "eval_ai_policy.py", "ev_pol")
ev_doc = load(ROOT / "scripts" / "eval_documents.py", "ev_doc")
SAMPLES, CACHE = ROOT / "sample_data", ROOT / "ai_cache"
PATIENT = "Ramesh Kumar"


def plain(o):
    if dataclasses.is_dataclass(o):
        return {f.name: plain(getattr(o, f.name)) for f in dataclasses.fields(o)}
    if isinstance(o, dict):
        return {k: plain(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [plain(x) for x in o]
    if isinstance(o, set):
        return sorted(plain(x) for x in o)
    if isinstance(o, (datetime.date, datetime.datetime)):
        return o.isoformat()[:10]
    return o


def save(name, data):
    (OUT / name).write_text(json.dumps(plain(data), indent=1, ensure_ascii=False), encoding="utf-8", newline="\n")
    print(f"{name}: {len(data)} entries")


def policy_text(name):
    with pdfplumber.open(SAMPLES / "policy" / name) as pdf:
        pages = [p.extract_text() or "" for p in pdf.pages]
    return pages, "\n".join(pages)


POLICIES = sorted(p.name for p in (SAMPLES / "policy").iterdir())
DOCS = [f"{s}/{p.name}" for s in ("with_issues", "fixed", "realistic") for p in sorted((SAMPLES / s).iterdir())]

# 1. text + saved (masked) AI answers for every sample file
texts, runs = {}, []
for n in POLICIES:
    pages, text = policy_text(n)
    texts["policy/" + n] = {"source": "pdf", "pages": pages, "text": text}
    runs.append({"kind": "policy", "sample": "policy/" + n, "answer": json.loads(ai_policy._cache_path(text).read_text())})
parsed = {}
for d in DOCS:
    doc = parse_document(d.split("/")[1], (SAMPLES / d).read_bytes())
    texts[d] = {"source": doc.source, "text": doc.text}
    parsed[d] = doc
    runs.append({"kind": "document", "sample": d, "answer": json.loads(ai_document._cache_path(doc.text).read_text())})
save("texts.json", texts)
save("ai_runs.json", runs)
save("parsed_documents.json", copy.deepcopy(parsed))

# 2. policy reading: rules, BM25 search, saved run, and the verifier stress test
pol = {}
for n in POLICIES:
    pages, text = policy_text(n)
    clauses, rules, index = load_policy(text)
    facts, report, mode = ai_policy.read_policy(text, clauses, None, pages, extra_names=[PATIENT])
    qs = ["Are pharmacy bills after discharge covered?", "room rent limit", "what documents do I submit", "cosmetic surgery", "zzz"]
    pol[n] = {"clauses": clauses, "rules": rules, "facts": facts, "report": report, "mode": mode, "room_rent_limit": facts.room_rent_limit,
              "search": {q: [[c.cid, round(s, 6)] for c, s in index.search(q)] for q in qs}}
save("policies.json", pol)

cases = []
for n, key in ev_pol.KEY.items():
    pages, text = policy_text(n)
    good = {f: {"value": v, "quote": q} for f, (v, q) in key.items()}
    variants = [("good", text, good), ("empty", text, {}), ("not a dict", text, [])]
    for f, (v, q) in key.items():
        other = next(o for o in ev_pol.SCALAR if o != f and key[o][0] != v)
        for label, item in (("invented", {"value": v * 2, "quote": f"Cover is limited to {v * 2:g} for this benefit."}), ("misread", {"value": v * 10, "quote": q}),
                            ("off-topic", {"value": key[other][0], "quote": key[other][1]}), ("not a number", {"value": "abc", "quote": q}), ("no quote", {"value": v})):
            variants.append((f"{f}: {label}", text, {**good, f: item}))
    extra = "\n9.9 Room charges are payable up to 3% of the sum insured per day. Expenses during the 10 days before admission are covered. Claims are to be filed within 10 days of discharge. Expenses for 20 days after discharge are covered."
    variants.append(("conflicting clauses", text + extra, good))
    variants.append(("unusual", text.replace("within 45 days", "within 3 days"), {**good, "submit_within_days": {"value": 3, "quote": "The claim must be lodged within 3 days from the date of discharge."}}))
    variants.append(("lists", text, {"policy_number": {"value": "NOPE-1", "quote": "x"}, "non_payable": {"value": ["Gloves", "ambulance"], "quote": "Gloves"},
                                     "insured_persons": {"value": "Ramesh", "quote": ""}, "required_docs": {"value": ["discharge summary"], "quote": "discharge summary"}}))
    for label, t, data in variants:
        facts, report = ai_policy._finish(data, t, parse_clauses(t), pages, extract_facts(t, parse_clauses(t)))
        cases.append({"policy": n, "label": label, "text": t, "pages": pages, "data": data, "facts": facts, "report": report})
save("policy_verify_cases.json", cases)

# 3. long policies: which text is shown to the model
from test_long_policy import HEADER, LONG, TOPICS                                      # noqa: E402
prose = HEADER + "\n\n".join(f"Paragraph about {TOPICS[i % len(TOPICS)]} and general matters of the contract." * 3 for i in range(300)) + \
    "\n\nRoom rent is limited to 1.5% of the Basic Cover for every day of stay.\n\nAll claims must be lodged within 45 days from discharge."
sel = []
for label, t, limit in (("long", LONG, 14000), ("long, small limit", LONG, 2800), ("prose", prose, 14000), ("short", texts["policy/" + POLICIES[0]]["text"], 14000)):
    shown, truncated = ai_policy.select_text(t, parse_clauses(t), limit)
    sel.append({"label": label, "text": t, "limit": limit, "shown": shown, "truncated": truncated})
save("select_text_cases.json", sel)

# 4. redaction
red = []
extra_texts = ["Policy Number: SCP-2026-778812. Insured: Mr Ramesh Kumar and Smt. Lakshmi Kumar. Call +91 98765 43210 or 9876543210, mail ramesh.k@example.com. "
               "PAN ABCDE1234F, Aadhaar 1234 5678 9012, member UHID884455667.", "Sum Insured: Rs 3,00,000 and Rs 10000000 max; 1.5% per day; bill no SM-5521.",
               "Policy No: HS-99-1234567\nInsured Persons: Asha Verma, Dev Verma\nPatient Name: Asha Verma\nRoom rent 1%.",
               "UHID: X1 Pt. Name : Asha Verma Age/Sex : 40/F Bill Date : 12-Dec-26", "RAMESH   KUMAR signed. Ramesh\nKumar paid. Account 123456789012345."]
for t in [v["text"] for v in texts.values()] + extra_texts:
    r = Redactor.from_text(t, names=[PATIENT])
    masked = r.redact(t)
    red.append({"text": t, "names": [PATIENT], "masked": masked, "map": r.map, "restored": r.restore(masked)})
save("redact_cases.json", red)

# 5. documents: the saved AI run, and the verifier against right and wrong answers
save("read_documents.json", {d: ai_document.read_document(copy.deepcopy(parsed[d]), None, names=[PATIENT, "Lakshmi Kumar"]) for d in DOCS})
from test_ai_document import GOOD, OCR                                                 # noqa: E402
vc = []


def vcase(label, data, text, source="pdf"):
    fields, rows = ai_document.verify_document(data, text, source)
    vc.append({"label": label, "data": data, "text": text, "source": source, "fields": fields, "rows": rows})


for n in ev_doc.KEY:
    t = texts["realistic/" + n]
    vcase(f"{n}: good", ev_doc.KEY[n], t["text"], t["source"])
    for label, _, data in ev_doc.attacks(n):
        vcase(f"{n}: {label}", data, t["text"], t["source"])
BILL = texts["with_issues/hospital_bill.pdf"]["text"]
vcase("bill good", GOOD, BILL)
for label, change in {
    "room only in room_line": {"line_items": GOOD["line_items"][1:]}, "missing line": {"line_items": GOOD["line_items"][:-1]},
    "total as item": {"line_items": GOOD["line_items"] + [{"description": "Total", "amount": 57250, "quote": "Total 57,250"}]},
    "wrong description": {"line_items": [{"description": "Helicopter transfer", "amount": 15000, "quote": "Surgeon Fee 15,000"}]},
    "odd items": {"line_items": ["x", {"description": "", "amount": 5}, {"description": "Tab", "amount": None}, {"description": "Surgeon Fee", "amount": "15,000", "quote": "Surgeon Fee 15,000"}, {"description": "Fee", "amount": 1.5, "quote": "x"}]},
    "type other": {"doc_type": {"value": "other", "quote": "x"}}, "type invented quote": {"doc_type": {"value": "hospital_bill", "quote": "Grand Hotel"}},
    "wrong role": {"discharge_date": {"value": "08/12/2026", "quote": "Date of Admission: 08/12/2026"}}, "bad date": {"discharge_date": {"value": "2026-12-12", "quote": "Date of Discharge: 12/12/2026"}},
    "date elsewhere": {"discharge_date": {"value": "08/12/2026", "quote": "Date of Discharge: 12/12/2026"}}, "bad total": {"total": {"value": "lots", "quote": "Total 57,250"}},
    "room no days": {"room_line": {"description": "Room", "days": None, "rate": None, "amount": 24000, "quote": "Room Rent (4 days @ 6,000) 24,000"}},
    "room wrong days": {"room_line": {"description": "Room", "days": 5, "rate": 6000, "amount": 24000, "quote": "Room Rent (4 days @ 6,000) 24,000"}}, "room not dict": {"room_line": "x"},
}.items():
    vcase("bill " + label, {**GOOD, **change}, BILL)
vcase("not a dict", [], BILL)
vcase("type mismatch", {"doc_type": {"value": "hospital_bill", "quote": "Greenfield Clinic"}}, "Greenfield Clinic\nTablet Paracetamol twice a day\n")
vcase("room arithmetic", {"room_line": {"description": "Room charges", "days": 4, "rate": 6000, "amount": 25000, "quote": "Room charges 4 days x 6,000 = 25,000"}}, "Room charges 4 days x 6,000 = 25,000\n")
damaged = OCR.replace("Pantoprazole", "Pantoprazo1e").replace("Amoxiclav", "Amoxic1av")
pan = lambda amount: {"line_items": [{"description": "Pantoprazole 40 mg x 10", "amount": amount, "quote": f"Pantoprazole 40 mg x 10 Rs {amount}"}]}   # noqa: E731
for src in ("ocr", "pdf"):
    vcase(f"damaged text {src}", pan(900), damaged, src); vcase(f"wrong digit {src}", pan(800), OCR, src)
for w in ("12/12/2026", "12-12-26", "12.12.2026", "12 Dec 2026", "12-Dec-26", "12 December 2026", "December 12, 2026", "Dec 12 2026", "12/12/26", "112/12/2026"):
    vcase("date " + w, {"date": {"value": "12/12/2026", "quote": f"Bill date: {w}"}}, f"Final Bill\nBill date: {w}\n")
save("document_verify_cases.json", vc)

# 6. names, similarity, payment trigger
names = ["Ramesh Kumar", "Mr Ramesh Kumar", "MR. RAMESH  KUMAR", "Shri Ramesh Kumar", "Smt. Lakshmi Kumar", "R. Kumar", "R Kumar", "Ramesh Kumaar", "Rameshh Kumar",
         "Ramesh K. Kumar", "Lakshmi Kumar", "Laxmi Kumar", "Suresh Reddy", "S. Kumar", "Kumar Ramesh", "Kumar", "Ramesh", "R. K. Kumar", "Dr.", "", None]
save("name_cases.json", [{"a": a, "b": b, "result": checks.name_match(a, b)} for a in names for b in names])
rnd = random.Random(1)
words = [w for v in texts.values() for w in v["text"].lower().splitlines() if len(w) > 5]
pairs = []
for _ in range(300):
    a = rnd.choice(words); b = list(rnd.choice(words) if rnd.random() < .4 else a)
    for _ in range(rnd.randint(0, 5)):
        b[rnd.randrange(len(b))] = rnd.choice("abcde1 ")
    b = "".join(b)
    pairs.append({"a": a, "b": b, "ratio": difflib.SequenceMatcher(None, a, b, autojunk=False).ratio()})
save("ratio_cases.json", pairs)
save("payments.json", [{"payment": p, "opted_in": o, "result": trigger.detect(p, o)} for p in trigger.SAMPLE_PAYMENTS for o in (True, False)])

# 7. whole claims: every policy x scenario x AI switch x patient
claims = []
for n in POLICIES:
    pages, text = policy_text(n)
    for use_ai in (True, False):
        for scen in ("with_issues", "fixed", "realistic"):
            for patient in (PATIENT, "Lakshmi Kumar", "Someone else"):
                facts, _, mode = ai_policy.read_policy(text, parse_clauses(text), None, pages, use_ai=use_ai, extra_names=[patient])
                docs = [ai_document.read_document(copy.deepcopy(parsed[d]), None, use_ai, names=[patient, *facts.insured_persons]) for d in DOCS if d.startswith(scen)]
                f = checks.run_checks(docs, facts, patient)
                claims.append({"policy": n, "use_ai": use_ai, "scenario": scen, "patient": patient, "mode": mode, "doc_modes": [d.ai_mode for d in docs],
                               "findings": f, "score": checks.readiness(f), "checklist": checks.checklist(f), "checklist_text": checks.checklist_text(f)})
D, F = __import__("claim_companion.documents", fromlist=["Document"]).Document, __import__("claim_companion.policy", fromlist=["PolicyFacts"]).PolicyFacts
day = datetime.date
odd = [
    ([D("a.png", "x", "ocr", readable=False)], F()), ([], F()),
    ([D("b.pdf", "x", "pdf", "hospital_bill", PATIENT, total=600, items=[("Cottonwood ward charges", 100), ("Gloves (box of 50)", 200), ("Surgical glove set", 100), ("Syringe 5ml", 100), ("Face mask N95", 100)])],
     F(non_payable=["cotton", "gloves", "face masks", "syringes"], insured_persons=[PATIENT])),
    ([D("b.pdf", "x", "pdf", "hospital_bill", "R. Kumar", {"discharge": day(2026, 12, 1)}, 33001, [("Private ward bed (3 nights)", 21000), ("Surgeon", 12000)],
        room_line={"description": "Private ward bed (3 nights)", "days": 3, "rate": 7000, "amount": 21000, "quote": "x"}),
      D("p.pdf", "x", "pdf", "pharmacy_bill", PATIENT, {"date": day(2027, 6, 1)}, 500)],
     F(sum_insured=300000, room_rent_pct=1.5, post_days=90, kyc_above=20000, required_docs=["claim form", "lab reports", "proof of payment", "tea"], cite={"room_rent": "2.1"})),
]
direct = []
for docs, facts in odd:
    f = checks.run_checks(docs, facts, PATIENT)
    direct.append({"docs": docs, "facts": facts, "patient": PATIENT, "findings": f, "score": checks.readiness(f), "checklist": checks.checklist(f)})
save("claims.json", claims)
save("check_cases.json", direct)
