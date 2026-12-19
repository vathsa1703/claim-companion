# Claim Companion: pitch and demo script (3 minutes)

Written for: the hackathon judges and whoever presents. Everything shown in the demo is fictional sample data.

## One sentence
After you pay a hospital bill with Paytm, Claim Companion reads your policy and your papers, finds what the insurer would query **before you send the claim**, and builds the packet. The AI proposes; code verifies.

## The stakes (say these, with the sources)
- IRDAI data, as reported for FY2024-25: about 3.26 crore health claims, roughly **87% settled and 8% repudiated**, about 5% pending. Source is press coverage of the annual report, so **open the IRDAI report and check the number before you say it on stage.**
  - [IRDAI Annual Report 2024-25 highlights](https://algatesinsurance.in/irdai-annual-report-2024-25-highlights/)
  - [Business Standard on FY24 rejections](https://www.business-standard.com/finance/personal-finance/health-insurance-claims-rejection-up-19-10-in-fy24-irdai-report-124122700754_1.html)
- Honest gap to name: IRDAI does **not** publish *why* claims are rejected ([report](https://www.insurancebusinessmag.com/asia/news/life-insurance/irdai-cannot-explain-why-health-insurance-claims-go-unpaid-583814.aspx)). So we do not claim "we fix X% of rejections". We claim: we catch the document and policy problems that are checkable before sending.
- Do not say a rupee figure for "money saved" unless it comes from the demo claim itself (below).

## The demo, step by step
| Time | Screen | Say |
|---|---|---|
| 0:00 | Payment | "Ramesh paid Rs 57,250 to City Care Hospital with Paytm. The app notices a health payment, and only the business type." |
| 0:20 | Policy + terms | "It reads his policy. Every term it uses is checked against the policy text. If the AI can't prove a value, it isn't used." |
| 0:40 | Documents, first upload | "He uploads his papers as they came from the hospital." |
| 1:00 | Checklist (first upload) | Score 62, **8 of 12 checks passed**. Show **What is at stake** (2 problems an insurer would query, about Rs 11,499 of likely deductions) and **If you sent this today**: the query letter. "This is what he would have received weeks later." |
| 1:30 | Evidence | Open one finding. "Each problem shows the exact line it came from, and the clause it rests on." |
| 1:50 | Fix, then "After fixing" | **10 of 12**, score 92. The bar fills. "Two problems solved before the insurer saw them." |
| 2:05 | Room simulator | Drag the room rent slider: "one step up in room cost and the deduction jumps". Show the working and the clause under it. |
| 2:10 | Hospital network | "It also checks the hospital against the network list: in network, cashless possible." Switch policy to Secure Care Plus: **not on the network**, different answer for the same hospital. |
| 2:30 | Packet PDF + Ask | Download the packet. Ask a question in Hindi; the answer cites clause numbers. |
| 2:50 | Privacy | "Names, phone numbers, policy numbers are masked before anything goes to the AI. Delete my data removes the claim." |

Numbers that must hold (with the AI switch off): Health Shield 62 (8/12) then 92 (10/12); Secure Care Plus 82 (5/7) then 97 (6/7). With live AI Secure Care Plus reads 62 (8/12) then 92 (10/12).

## Why the Paytm hook is real
- The trigger is the payment itself: the merchant category and amount are already on the user's Paytm screen. The app asks permission, reads only the type of business, and can be switched off.
- Paytm already holds the receipt (Mode: UPI (Paytm) appears on the bill), so the payment receipt, one of the required documents, needs no upload in a real integration.
- What is built: the payment screen and trigger rules. What is **not** built: a real Paytm integration. Say "concept", as the footer does.

## Distribution (answer when asked "how does it reach users?")
1. **Inside the payments flow**: a card after a hospital or pharmacy payment, "Your health policy may cover this".
2. **Insurer and TPA partners**: fewer incomplete claims is a cost saving for them, so they have a reason to want it. Not yet tested with anyone.
3. **Employer and family policies**: one person often files for the whole family.
Be clear that none of these is validated yet; they are the plan, not results.

## Honest limits (say them before a judge finds them)
- The network list is a **fictional demo file**; production needs each insurer's own list or API.
- The readiness checklist shows how complete and consistent the papers are. It is **not** a prediction of approval.
- Tested on sample documents we made, plus messy-layout versions. Not on real patient data.
- Free AI plan limits (about 100 requests a day), so the demo uses saved answers for the sample files.

## Likely questions
- *"What if the AI is wrong?"* Every value must be found in the document or policy text and pass a code check, or it is dropped. Measured on our test set: 0 wrong values used.
- *"Is my data safe?"* Masked before sending, results expire and can be deleted. Say what the Settings screen says, including that masking can miss unusual details.
- *"Why not just ask a chatbot?"* A chatbot can invent a clause. This shows the line it came from, and does the sums in code.
