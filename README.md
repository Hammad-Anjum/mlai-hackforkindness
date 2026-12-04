# RuralPass — Minimal Rural Credentialling & Clinical Protocol MVP

> **Hackathon MVP:** Compresses rural Australian hospital credentialling from **2–4 weeks & 3–5 hours of paperwork** into a **15-minute AI-prepared human review**, and ranks **facility-specific clinical protocol PDFs** by disease match probability via **Hybrid RAG + `Jev` / `Decisions API`**.

---

## Quickstart (Zero External Dependencies!)

Built on **Node.js built-in TypeScript + native `node:sqlite` (with `FTS5 BM25`)** — **0 npm packages to install, 0 sign-up forms, starts in `<100ms`**.

```bash
# 1. Start the portal at http://localhost:3000
npm start

# 2. Run all 7 end-to-end compliance, isolation & AI verification suites
npm test
```

*(Optional)* To test live cloud System-1/System-2 models alongside the built-in calibrated `Jev` engine, export `TYPESAFE_JEV_API_KEY`, `GEMINI_API_KEY`, or `OPENAI_API_KEY` (see [`.env.example`](file:///Users/hammad/Desktop/repos/test/hfk/.env.example)) and switch models in the top bar.

---

## Core Project Documents

| File | Description |
| :--- | :--- |
| [**`TRUTH.md`**](file:///Users/hammad/Desktop/repos/test/hfk/TRUTH.md) | **Immutable source of truth** containing the verbatim problem brief, solution design, and Q&A (untouched). |
| [**`RESEARCH.md`**](file:///Users/hammad/Desktop/repos/test/hfk/RESEARCH.md) | Deep dive on TypeSafe **`Jev`** & **`Decisions API`** (`noul`, `choice`, `score`) + Australian regulations (**ACSQHC**, **TGA 5-Limb CDSS Exemption**, **Privacy Act APPs**, **Ahpra**). |
| [**`TECHNICAL_SPEC.md`**](file:///Users/hammad/Desktop/repos/test/hfk/TECHNICAL_SPEC.md) | Architecture, data schema, pluggable System-1/System-2 AI router, Smallest-Gap mapper, and Dependency Graph spec. |
| [**`TASKS.md`**](file:///Users/hammad/Desktop/repos/test/hfk/TASKS.md) | Completed 6-phase engineering checklist & regulatory gates. |
| [**`data/protocols/manifest.json`**](file:///Users/hammad/Desktop/repos/test/hfk/data/protocols/manifest.json) | **13 real, official Australian clinical protocol PDFs** (~9.5 MB) across **QLD Rural & Remote**, **NSW Health**, and **WA Country Health Service**. |

---

## Minimal Codebase Map

- [`src/db.ts`](file:///Users/hammad/Desktop/repos/test/hfk/src/db.ts) — Single-file native `node:sqlite` store + `FTS5 BM25` virtual index + auto-seed of 3 Australian rural hospital networks, 3 synthetic demo doctors, and 13 real protocol PDFs.
- [`src/ai.ts`](file:///Users/hammad/Desktop/repos/test/hfk/src/ai.ts) — Pluggable `Jev` / `Decisions API` router (`calibrated-hybrid`, `typesafe-jev`, `gemini-decision-1`, `gemini-2.5-flash`, `openai-decisions`), Smallest Remaining Gap evaluator, protocol probability reranker, and change materiality scorer.
- [`src/server.ts`](file:///Users/hammad/Desktop/repos/test/hfk/src/server.ts) — Minimal HTTP API + verbatim PDF streamer enforcing permission-to-apply checks, single-hospital tenant isolation, mandatory human sign-off, expertise PDF auto-provisioning, PHI scrubbing, and change consequence tracking.
- [`public/index.html`](file:///Users/hammad/Desktop/repos/test/hfk/public/index.html) / [`public/app.js`](file:///Users/hammad/Desktop/repos/test/hfk/public/app.js) / [`public/styles.css`](file:///Users/hammad/Desktop/repos/test/hfk/public/styles.css) — Clean, low-text, **no-signup** dual portal (`Doctor View` ↔ `Hospital View`).
- [`src/verify.ts`](file:///Users/hammad/Desktop/repos/test/hfk/src/verify.ts) — Automated end-to-end verification suite.

---

## 60-Second Demo Walkthrough (No Sign-Ups)

1. **Both Sides & Permission Verification:**
   - Open **Doctor View** (`Dr. Liam O'Connor — Available`): he sees all 3 hospitals, holds verified permission for **QLD Rural & Remote**, and is blocked (`403`) if clicking **Apply** on **NSW Health** or **WA Country Health**.
   - Switch to **Hospital View** (`NSW Health Rural` → *Available Doctors*): see unassigned doctors (`Liam`, `Priya`) and grant permission to apply in 1 click.
2. **Smallest Remaining Gap + 15-Minute Fast-Track:**
   - In **Doctor View** (`Liam`), click **Fast-Track Apply** on **QLD Rural & Remote**:
     - `Req A & Req B`: *Verified (`96%`) — shared certificate mapping.*
     - `Req C`: *Missing referee confirmation* → click **`+ Upload Referee Letter`** to close it live.
     - `Req D`: *Interstate WA Neonatal cert flagged (`68%`) for human equivalence decision.*
3. **Mandatory Human Check → Single-Hospital Isolation & Auto-Provisioned PDFs:**
   - Switch to **Hospital View** (`QLD Rural & Remote` → *15-Min AI Review Queue*): click **Accept as Equivalent** on `Req D`, then **Human Sign-Off: Approve & Provision PDFs**.
   - Switch back to **Doctor View** (`Liam`):
     - **Single-hospital isolation activates** — NSW & WA disappear completely (`403` on cross-hospital access).
     - All **5 QLD Rural clinical protocol PDFs** matching Liam’s expertise unlock automatically; search any presentation (`neonatal resus`, `sepsis MRSA`) to rank via `RAG + Jev` and view the **verbatim official PDF** inline. *(Or select `Dr. Sarah Chen` to inspect WA Country Health’s protocols right away.)*
4. **Consequences of a Change (Non-Destructive Dependency Tracking):**
   - In **Hospital View** → *Protocols & Change Impact*, click **Change Rule** or **Update Protocol**: the system traces affected applications, onboarding docs, workflows, and clinicians for authorised human review **without ever auto-revoking active clinical privileges**.
