# TRUTH — Immutable Source of Truth

> **IMPORTANT:** This file contains the exact original brief, solution specification, requirements, and clarifications provided by the user. It must **never** be edited or modified.

---

## Original User Brief & Prompt

```text
hi gemini, heres a brief of the problem we are trying to solve:
How might we use AI to solve any one of three problems that take up a rural doctor's
time: credentialling, finding the right hospital protocol, and arranging a patient transfer?
2 TO 4 WEEKS
to be credentialled at a single hospital,
after 3 to 5 hours of paperwork
1,000+ PDFS
of clinical protocols at the most recent
hospital I worked in
5 TO 8 CALLS
to get one sick patient transferred to a
larger hospital
1. DESCRIBE THE PROBLEMS IN 30 SECONDS
Rural hospitals run on very few doctors, and three things take up their time. Credentialling: before a doctor can start at any
hospital they complete 3 to 5 hours of paperwork, and approval can take 2 to 4 weeks. Protocols: every hospital has its own areaspecific clinical protocols, spread across hundreds of PDFs that are impossible to get through on shift. Transfers: when a patient
is too sick for the hospital, the doctor makes 5 to 8 phone calls to move that one patient. All three come back to one problem:
nothing stays with the doctor, so everything is repeated, manual and onerous.
2. WHY IS THIS A PROBLEM, AND WHAT CONTRIBUTES TO IT?
Credentialling is a necessary safety check of Ahpra registration, ID documents and medical indemnity insurance, but nothing is
shared between hospitals, so each one starts again from zero. A wait of 2 to 4 weeks makes the workforce very inflexible when a
rural hospital needs cover now. Protocols differ from hospital to hospital and sit in many separate PDFs; the most recent hospital
I worked in had over a thousand for different clinical presentations, so a doctor who is new to the site cannot find the right one
when it matters. A transfer means calling the specialists at the larger hospital, the ambulance paramedics and the nurses, and
repeating the same story on every call while the patient is still sick.
3. WHAT ARE WE DOING NOW TO SOLVE IT?
Credentialling is done facility by facility with forms, email and manual checks. Protocols are found by searching the hospital
intranet, asking the nurses or falling back on general guidelines. Transfers are arranged by phone, one call at a time, with the
handover repeated by voice. Each approach works eventually, but all three depend on a doctor or an administrator repeating the
same information by hand.
for this, heres a solution we came up with:
heres a combined solution:
A) a website that combines the first two problems, credentialling and pdf protocols. imagine a wesbite where the doctor uploads his documents, an AI checks it against the given criteria (both a personal ai that checks the doctors credentials and a hospital ai that checks the forms that the doctor has for the doctor) and both run a similarity check/comparison and fill the forms for the doctor and fast track the application into 15 minutes with a final human check. 
B) the website also has indexed PDFs (using a simple RAG + jev approach where each pdf is indexed and ranked on probability relating to a disease/protocol) for speed jev makes it very quick.

a mini addition for this solution includes things such as:
An application that explains the smallest remaining gap

Instead of returning “application incomplete”, the system maps each hospital requirement to supporting evidence.

For example:
“This certificate supports requirements A and B. Requirement C still needs a referee confirmation. Your existing document may support requirement D, but an authorised reviewer must decide whether it is equivalent.”

The doctor gets a precise path to completion, while the reviewer sees the evidence and unresolved questions.
another:
A system that follows the consequences of a change

Connect documents, requirements, approvals and protocols through explicit dependencies.

If a hospital changes a training requirement, the system identifies:
- Which applications need reassessment.
- Which onboarding materials refer to the old requirement.
- Which doctors need notification or review.
If a protocol changes, it shows the substantive differences and affected workflows. It should flag consequences for authorised review, rather than automatically changing someone’s privileges.


so first, ask any ambiguities, then for this hackathon i am tackling the given problem. the solution is a portal for both doctors and hospitals to register, doctors upload their documents, hospitals verify (via ai) and then after the dcotor is approved, they automatically get the pdfs associated to their expertise for that hospital (i want you to fetch the pdfs as well for like 2-3 hospitals for now). do the following:
1. a readme 
2. a technical spec
3. a truth (that contains everything i have given you and is to not be edited by you).
4. research
then, lets focus on building. break everything into task lists. also make sure whatever is built is under any guidlines or regulations that exist
```

> *Note on minor transcription typo in original prompt line:* `both a personal ai that checks the doctors credentials and a hospital ai that checks the forms that the hospital has for the doctor` — preserved verbatim above from the user's message:
> `A) a website that combines the first two problems, credentialling and pdf protocols. imagine a wesbite where the doctor uploads his documents, an AI checks it against the given criteria (both a personal ai that checks the doctors credentials and a hospital ai that checks the forms that the hospital has for the doctor) and both run a similarity check/comparison and fill the forms for the doctor and fast track the application into 15 minutes with a final human check.`

---

## User Clarifications (Ambiguity Resolution Q&A)

1. **Q: In "simple RAG + jev approach", what does "jev" stand for so we implement the exact retrieval/ranking pipeline you want?**
   - **User Answer:** `jev is the new decision model (like decisions api), does it work for this scenario?`

2. **Q: Which 2–3 hospitals should we source clinical protocol PDFs from?**
   - **User Answer:** `(Recommended) Australian public/rural health services with publicly available protocol PDFs (e.g. QLD Rural & Remote / NSW Health / WACHS)`

3. **Q: What tech stack and AI provider do you want to use for the hackathon build?**
   - **User Answer:** `use the recommended, but keep it open for testing with other models for a higher/better accuracy or speed tradeoff`
   *(Recommended option referenced: Next.js (TypeScript) full-stack + SQLite/Drizzle + Gemini API (vision/docs + embeddings))*

4. **Q: Which regulatory and compliance framework should govern the architecture and UI guardrails?**
   - **User Answer:** `(Recommended) Australian healthcare standards (Privacy Act/APPs, ACSQHC Credentialling Standard, Ahpra check flow, TGA CDS exemption guardrails) with synthetic demo doctor data`
