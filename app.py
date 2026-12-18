"""Claim Companion - working prototype (Streamlit).
Run:  streamlit run app.py      (optional: GROQ_API_KEY in .env for AI explanations)
All sample data is fictional."""
from pathlib import Path
from datetime import datetime
import io
import pdfplumber
import streamlit as st
from claim_companion.policy import load_policy
from claim_companion.documents import parse_document
from claim_companion.checks import run_checks, readiness, checklist, checklist_text
from claim_companion.trigger import SAMPLE_PAYMENTS, detect
from claim_companion import explain, packet, ai_policy, ai_document
import hashlib
import html

ROOT = Path(__file__).parent / "sample_data"
st.set_page_config(page_title="Claim Companion", page_icon="🩺", layout="centered")

st.markdown("""
<style>
.block-container{max-width:780px;padding-top:2rem}
h1{font-size:2.1rem!important;margin-bottom:0!important}
.tag{color:#555;font-size:.95rem;margin-bottom:1rem}
.step{display:flex;align-items:center;gap:.6rem;margin:1.6rem 0 .4rem}
.step b{background:#111;color:#fff;border-radius:50%;width:1.7rem;height:1.7rem;display:inline-flex;
  align-items:center;justify-content:center;font-size:.85rem}
.step span{font-size:1.25rem;font-weight:700}
.pay{display:flex;justify-content:space-between;align-items:center;border:1px solid #e6e6e6;border-radius:12px;
  padding:.7rem .9rem;margin:.35rem 0;background:#fff}
.pay.hit{border:2px solid #111;background:#fafafa}
.pay small{color:#777}
.invite{background:#111;color:#fff;border-radius:10px;padding:.55rem .8rem;margin:.2rem 0 .6rem;font-size:.92rem}
.card{border-radius:12px;padding:.7rem .9rem;margin:.45rem 0;border:1px solid #e3e3e3;background:#fff}
.card .t{font-weight:700} .card .d{font-size:.92rem;margin:.15rem 0} .card .e{font-size:.8rem;color:#666}
.card .f{font-size:.88rem;margin-top:.25rem}
.blocker{border-left:6px solid #d93025} .warning{border-left:6px solid #f29900}
.info{border-left:6px solid #1a73e8} .ok{border-left:6px solid #188038}
.ring{width:150px;height:150px;border-radius:50%;display:flex;align-items:center;justify-content:center;margin:auto}
.ring div{width:118px;height:118px;border-radius:50%;background:#fff;display:flex;flex-direction:column;
  align-items:center;justify-content:center}
.ring b{font-size:2.2rem;line-height:1} .ring small{color:#666;font-size:.75rem}
.note{font-size:.8rem;color:#666}
.clause{background:#f5f5f5;border-radius:8px;padding:.5rem .7rem;font-size:.85rem;margin:.3rem 0}
.ev{border:1px solid #e3e3e3;border-radius:10px;padding:.55rem .8rem;margin:.35rem 0;background:#fff}
.ev .h{display:flex;justify-content:space-between;align-items:center;gap:.5rem}
.ev .v{font-weight:700} .ev .q{font-size:.84rem;color:#333;background:#f6f6f6;border-radius:6px;padding:.3rem .5rem;margin-top:.3rem}
.ev .r{font-size:.82rem;margin-top:.25rem}
.chip{font-size:.72rem;font-weight:700;border-radius:20px;padding:.12rem .55rem;white-space:nowrap}
.verified{background:#e6f4ea;color:#137333} .needs_review{background:#fef7e0;color:#b06000}
.rejected{background:#fce8e6;color:#c5221f} .not_found{background:#f1f3f4;color:#5f6368}
.mode{border-radius:10px;padding:.45rem .8rem;font-size:.88rem;margin:.4rem 0}
</style>
""", unsafe_allow_html=True)


def inr(n) -> str:
    """Indian digit grouping: 300000 -> 3,00,000."""
    s = str(int(n)); head, tail = s[:-3], s[-3:]
    while len(head) > 2:
        tail, head = head[-2:] + "," + tail, head[:-2]
    return (head + "," + tail) if head else tail


def step(n, title):
    st.markdown(f'<div class="step"><b>{n}</b><span>{title}</span></div>', unsafe_allow_html=True)


st.title("🩺 Claim Companion")
st.markdown('<div class="tag">Paid a hospital or pharmacy bill? See what your insurance covers, and get your claim ready.<br>'
            '<span class="note">Prototype · fictional sample data · the readiness checklist is not a prediction of approval · the insurer decides every claim</span></div>',
            unsafe_allow_html=True)

# 1 ---------------------------------------------------------------------------
step(1, "Payment moment")
opted = st.toggle("Allow healthcare-payment detection (opt-in, switch off any time)", value=True)
for p in SAMPLE_PAYMENTS:
    hit = detect(p, opted)
    st.markdown(f'<div class="pay {"hit" if hit else ""}"><div><b>{p["merchant"]}</b><br><small>{p["date"]}</small></div>'
                f'<b>₹{inr(p["amount"])}</b></div>', unsafe_allow_html=True)
    if hit:
        st.markdown(f'<div class="invite">💡 {hit}. Your health policy may cover this. Check now?</div>', unsafe_allow_html=True)
st.markdown('<span class="note">Paid in cash or by card? Upload a photo of the bill in step 4.</span>', unsafe_allow_html=True)

# Sidebar: the AI switch --------------------------------------------------------
with st.sidebar:
    st.markdown("### AI reading")
    use_ai = st.toggle("AI reading", value=True,
                       help="Controls both the policy and your documents. Off = only the fixed rule-based readers, "
                            "which understand one wording and one bill layout.")
    st.caption("The AI proposes each value with an exact quote from the policy or document. Code checks the quote is "
               "really there, the number is in the quote, the dates exist and the bill adds up. Only checked values are used.")
    st.caption("Live AI: " + ("connected (GROQ_API_KEY found)" if explain.available() else
                              "no key, so saved AI runs are used where available"))
    with st.expander("What is sent to the AI"):
        st.markdown(
            "- Only the **text** of the policy (the most relevant clauses), of each document you upload, and your **question**. "
            "Switch **AI reading** off and nothing is sent.\n"
            "- Before sending, **names, policy numbers, phone numbers, e-mail addresses and ID numbers are replaced** "
            "with placeholders like `[NAME_1]` or `[POLICY_NO]`. They are put back on this device, so the checks still "
            "run on your real documents.\n"
            "- **Still sent**, because the AI needs them: amounts, dates, diagnoses, tests and medicines, and the names of "
            "hospitals and doctors. A name the app does not recognise as the patient's (for example, one a blurry photo garbled) "
            "may also get through.\n"
            "- The mapping from placeholder to real value stays in memory. It is never saved or sent.\n"
            "- The AI's masked answer is saved on this device (`ai_cache/`) so the same file is not sent twice. "
            "The uploaded file itself is not saved.")

# 2 ---------------------------------------------------------------------------
step(2, "Who is the patient?")
c1, c2 = st.columns(2)
patient = c1.selectbox("Patient", ["Ramesh Kumar", "Lakshmi Kumar", "Someone else"])
POLICIES = {"Health Shield (sample)": "sample_health_shield_policy.pdf",
            "Secure Care Plus (sample, different wording)": "secure_care_plus_policy.pdf",
            "Upload my policy": None}
choice = c2.selectbox("Policy", list(POLICIES))
pol_file = c2.file_uploader("Policy wording (PDF)", type=["pdf"]) if POLICIES[choice] is None else None
pol_name = pol_file.name if pol_file else (POLICIES[choice] or "sample_health_shield_policy.pdf")
pol_bytes = pol_file.read() if pol_file else (ROOT / "policy" / pol_name).read_bytes()
with pdfplumber.open(io.BytesIO(pol_bytes)) as pdf:
    pol_pages = [(pg.extract_text() or "") for pg in pdf.pages]
pol_text = "\n".join(pol_pages)


@st.cache_data(show_spinner="AI is reading the policy…")
def read_cached(key, text, pages, use_ai, live, patient_name):
    """Cached per policy + switch, so Streamlit reruns do not call the model again.
    read_policy masks names and numbers before the prompt leaves this machine."""
    cl, _, _ = load_policy(text)
    chat = (lambda prompt: explain._chat([{"role": "user", "content": prompt}], 1500)) if live else None
    return ai_policy.read_policy(text, cl, chat, pages, use_ai=use_ai, extra_names=[patient_name])


clauses, _, index = load_policy(pol_text)
facts, report, mode = read_cached(hashlib.sha1(pol_bytes).hexdigest(), pol_text, pol_pages, use_ai, explain.available(), patient)
MODE = {"ai": ("#e6f4ea", "🤖 AI read this policy live. Every term below was checked against the policy text."),
        "ai-cached": ("#e8f0fe", "🤖 Recorded AI run for this policy (no network needed). Every term was checked against the policy text."),
        "rules": ("#f1f3f4", "⚙️ AI off: only the fixed rule-based reader ran. It understands one policy wording.")}
bg, msg = MODE[mode]
if use_ai and mode == "rules":
    msg = "⚠️ AI unavailable and no saved run for this policy, so only the fixed rule-based reader ran."
st.markdown(f'<div class="mode" style="background:{bg}">{msg}</div>', unsafe_allow_html=True)
if any(r.get("truncated") for r in report):
    st.warning("This policy is long. The AI was shown the most relevant clauses, but some clauses that may matter "
               "did not fit. Terms are still checked against the full policy; any term shown as 'not found' "
               "may exist in a part the AI did not see. Please check the policy PDF.")
st.markdown(f'<span class="note">Policy {facts.policy_number or "-"} · insured: {", ".join(facts.insured_persons) or "-"} · '
            f'{len(clauses)} clauses · {len(pol_pages)} page(s)</span>', unsafe_allow_html=True)

# 3 ---------------------------------------------------------------------------
step(3, "What your policy says")
c = facts.cite
rows = [
    ("Sum insured", f"₹{inr(facts.sum_insured)}" if facts.sum_insured else "-", c.get("sum_insured")),
    ("Room rent limit", f"₹{inr(facts.room_rent_limit)} per day" if facts.room_rent_limit else "-", c.get("room_rent")),
    ("Covered before admission", f"{facts.pre_days} days" if facts.pre_days else "-", c.get("pre_days")),
    ("Medicines after discharge", f"Covered for {facts.post_days} days" if facts.post_days else "-", c.get("post_days")),
    ("Submit claim within", f"{facts.submit_within_days} days of discharge" if facts.submit_within_days else "-", c.get("submit_within")),
    ("ID proof needed above", f"₹{inr(facts.kyc_above)}" if facts.kyc_above else "-", c.get("kyc")),
    ("Not payable", ", ".join(facts.non_payable[:5]) + ("…" if len(facts.non_payable) > 5 else "") or "-", c.get("non_payable")),
]
st.dataframe({"": [r[0] for r in rows], "Your policy": [r[1] for r in rows], "Clause": [r[2] or "-" for r in rows]},
             hide_index=True, use_container_width=True)
missing = [r[0] for r in rows if r[1] == "-"]
if missing:
    st.warning("Not read from this policy: " + ", ".join(missing) + ". The checks that need these terms are skipped.")

LABEL = {"policy_number": "Policy number", "insured_persons": "Insured persons", "sum_insured": "Sum insured",
         "room_rent_pct": "Room rent cap (% of sum insured per day)", "pre_days": "Days covered before admission",
         "post_days": "Days covered after discharge", "submit_within_days": "Claim deadline (days after discharge)",
         "kyc_above": "ID proof needed above", "required_docs": "Documents to submit", "non_payable": "Not payable items"}
CHIP = {"verified": "✓ Verified against the policy", "needs_review": "⚠ Needs your review",
        "rejected": "✕ Rejected", "not_found": "– Not found"}
if report:
    counts = {k: sum(r["status"] == k for r in report) for k in CHIP}
    with st.expander(f"🔍 How the AI read your policy: {counts['verified']} verified · {counts['needs_review']} to review · "
                     f"{counts['rejected']} rejected · {counts['not_found']} not found", expanded=True):
        st.caption("Only verified terms are used in the claim checks. Check any quote yourself on the page shown.")
        order = {"needs_review": 0, "rejected": 1, "verified": 2, "not_found": 3}
        for r in sorted(report, key=lambda r: order[r["status"]]):
            v = r["value"]
            v = ", ".join(map(str, v)) if isinstance(v, list) else ("-" if v is None else (f"₹{inr(v)}" if r["field"] in ("sum_insured", "kyc_above") else v))
            where = " · ".join(x for x in [f"Clause {r['cite']}" if r.get("cite") else "", f"page {r['page']}" if r.get("page") else ""] if x)
            quote = f'<div class="q">“{html.escape(r["quote"])}”</div>' if r.get("quote") and r["status"] != "not_found" else ""
            reason = f'<div class="r">{html.escape(r["reason"])}</div>' if r.get("reason") else ""
            st.markdown(f'<div class="ev"><div class="h"><span>{LABEL.get(r["field"], r["field"])}: <span class="v">{html.escape(str(v))}</span>'
                        f'<span class="note"> {where}</span></span><span class="chip {r["status"]}">{CHIP[r["status"]]}</span></div>'
                        f'{quote}{reason}</div>', unsafe_allow_html=True)
        st.download_button("Open the policy PDF to check a page", pol_bytes, file_name=pol_name, mime="application/pdf")

q = st.text_input("Ask your policy", "Are pharmacy bills after discharge covered?")
lang = st.radio("Answer in", ["English", "Hindi", "Kannada"], horizontal=True)
hits = index.search(q)


@st.cache_data(show_spinner="Asking the AI…")
def ask(question, cids, _clauses, language, names, policy_key, live):
    """Cached, so a click elsewhere on the page does not spend another model request. A failed call is not cached."""
    text, used = explain.answer(question, _clauses, language, names=names, use_ai=live)
    if live and _clauses and not used:
        raise RuntimeError(text)
    return text, used


try:
    text, used = ask(q, tuple(h[0].cid for h in hits), [h[0] for h in hits], lang, (patient, *facts.insured_persons),
                     hashlib.sha1(pol_bytes).hexdigest(), use_ai and explain.available())
except RuntimeError as e:
    text, used = str(e), False
st.success(text)
for cl, _ in hits[:2]:
    st.markdown(f'<div class="clause"><b>[{cl.cid}] {cl.section}</b> · {cl.text}</div>', unsafe_allow_html=True)
if not used:
    st.markdown('<span class="note">Quoting the clause directly. Switch AI reading on and add GROQ_API_KEY to .env for plain-language Hindi/Kannada answers.</span>',
                unsafe_allow_html=True)

# 4 ---------------------------------------------------------------------------
step(4, "Your documents")
scenario = st.radio("Sample claim", ["with_issues", "fixed"], horizontal=True,
                    format_func=lambda s: "📥 As first uploaded" if s == "with_issues" else "✅ After fixing")
ups = st.file_uploader("Or upload your own bills, summary, prescriptions (PDF or photo)",
                       type=["pdf", "png", "jpg", "jpeg"], accept_multiple_files=True)
files = [(u.name, u.read()) for u in ups] if ups else [(p.name, p.read_bytes()) for p in sorted((ROOT / scenario).iterdir())]


@st.cache_data(show_spinner="AI is reading your documents…")
def load_docs(files, use_ai, live, patient_name, insured):
    """Regex reader first, then the AI reading verified by code (ai_document.py). Cached per file set and switch."""
    chat = (lambda prompt: explain._chat([{"role": "user", "content": prompt}], 1800)) if live else None
    return [ai_document.read_document(parse_document(n, b), chat, use_ai, names=[patient_name, *insured]) for n, b in files]


docs = load_docs(tuple(files), use_ai, explain.available(), patient, tuple(facts.insured_persons))
for d in docs:  # last-resort LLM name/date fallback, only where neither reader found a patient
    if use_ai and d.patient is None and explain.available():
        got = explain.extract_fields(d.text, names=[patient])
        d.patient = got.get("patient_name")
        for k in ("date", "admission_date", "discharge_date"):
            if got.get(k):
                try:
                    d.dates[k.replace("_date", "")] = datetime.strptime(got[k], "%d/%m/%Y").date()
                except ValueError:
                    pass
st.dataframe([{"File": d.name, "Detected as": d.doc_type.replace("_", " ").title(), "Read by": "OCR (photo)" if d.source == "ocr" else "PDF text",
               "Patient": d.patient or "-", "Total": f"₹{inr(d.total)}" if d.total else "-"} for d in docs],
             hide_index=True, use_container_width=True)

DOC_LABEL = {"doc_type": "Document type", "patient_name": "Patient name", "date": "Document date",
             "admission_date": "Admission date", "discharge_date": "Discharge date", "total": "Total",
             "room_line": "Room charge line"}
for d in docs:
    if not d.evidence:
        continue
    cnt = {k: sum(r["status"] == k for r in d.evidence) for k in CHIP}
    with st.expander(f"How the AI read this document · {d.name}: {cnt['verified']} verified · {cnt['needs_review']} to review · "
                     f"{cnt['rejected']} rejected · {cnt['not_found']} not found"):
        st.caption("🤖 Recorded AI run." if d.ai_mode == "ai-cached" else "🤖 AI read this document live.")
        st.caption("Each value is used only if its quote is in the document and the numbers check out. "
                   "Where the AI had no verified value, the plain pattern reader filled the gap.")
        order = {"needs_review": 0, "rejected": 1, "verified": 2, "not_found": 3}
        for r in sorted(d.evidence, key=lambda r: order[r["status"]]):
            v = r["value"]
            if v is not None and r["field"] == "total":
                v = f"₹{inr(v)}"
            elif isinstance(v, list):
                v = ", ".join(map(str, v))
            quote = f'<div class="q">“{html.escape(r["quote"])}”</div>' if r.get("quote") and r["status"] != "not_found" else ""
            reason = f'<div class="r">{html.escape(r["reason"])}</div>' if r.get("reason") else ""
            label = html.escape(DOC_LABEL.get(r["field"], r["field"]))
            st.markdown(f'<div class="ev"><div class="h"><span>{label}: <span class="v">{html.escape("-" if v is None else str(v))}</span></span>'
                        f'<span class="chip {r["status"]}">{CHIP[r["status"]]}</span></div>{quote}{reason}</div>', unsafe_allow_html=True)
unread = [d.name for d in docs if d.readable and not d.evidence]
if use_ai and unread:
    st.warning("AI reading was not available (no key, no network or a rate limit) and there is no saved run for: "
               + ", ".join(unread) + ". Only the pattern reader ran on these.")
    if explain.available() and st.button("Try the AI reading again"):
        load_docs.clear()
        st.rerun()

# 5 ---------------------------------------------------------------------------
step(5, "Claim readiness checklist")
findings = run_checks(docs, facts, patient)
score = readiness(findings)
passed, ran = checklist(findings)
other = "fixed" if scenario == "with_issues" else "with_issues"
if not ups:
    other_docs = load_docs(tuple((p.name, p.read_bytes()) for p in sorted((ROOT / other).iterdir())),
                           use_ai, explain.available(), patient, tuple(facts.insured_persons))
    other_score = readiness(run_checks(other_docs, facts, patient))
else:
    other_score = None
col = "#d93025" if score < 70 else ("#f29900" if score < 90 else "#188038")
a, b = st.columns([1, 1.4])
a.markdown(f'<div class="ring" style="background:conic-gradient({col} {360 * passed / max(ran, 1):.0f}deg,#eee 0)"><div><b>{passed}/{ran}</b>'
           f'<small>checks passed</small></div></div>', unsafe_allow_html=True)
b.markdown(f"**{checklist_text(findings)}**")
b.markdown(f'<span class="note">Score {score}/100 (secondary)</span>', unsafe_allow_html=True)
blockers = sum(f.severity == "blocker" for f in findings)
eligible = sum(f.amount or 0 for f in findings if f.title.startswith("Pharmacy bill may be claimable"))
b.metric("Must fix before sending", blockers)
b.metric("Potentially eligible extra found", f"₹{inr(eligible)}")
if other_score is not None and scenario == "fixed":
    b.metric("Score change after fixes", f"{score}/100", delta=score - other_score)
st.markdown('<span class="note">The checklist shows how complete and consistent your documents are. It is not a prediction of approval. Checks that need a missing term or document are not counted.</span>',
            unsafe_allow_html=True)
order = ["blocker", "warning", "info", "ok"]
label = {"blocker": "Fix before sending", "warning": "Check", "info": "Expect", "ok": "Looks good"}
for f in sorted(findings, key=lambda x: order.index(x.severity)):
    st.markdown(f'<div class="card {f.severity}"><div class="t">{label[f.severity]} · {f.title}'
                f'{" · clause " + f.clause if f.clause else ""}</div><div class="d">{f.detail}</div>'
                f'<div class="e">Evidence: {f.evidence}</div>'
                f'{"<div class=f><b>What to do:</b> " + f.fix + "</div>" if f.fix else ""}</div>', unsafe_allow_html=True)

# 6 ---------------------------------------------------------------------------
step(6, "Your claim packet")
pdf_bytes = packet.build(patient, facts, docs, findings, score)
st.download_button("⬇️ Download claim packet (PDF)", pdf_bytes, "claim_packet.pdf", "application/pdf", type="primary")
st.markdown('<span class="note">You review and send the packet to your insurer. The insurer alone assesses and settles the claim.</span>',
            unsafe_allow_html=True)
