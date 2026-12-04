# Build Task Breakdown (`TASKS.md`)

> Minimal, zero-bloat hackathon MVP implementing [TRUTH.md](file:///Users/hammad/Desktop/repos/test/hfk/TRUTH.md), [RESEARCH.md](file:///Users/hammad/Desktop/repos/test/hfk/RESEARCH.md), and [TECHNICAL_SPEC.md](file:///Users/hammad/Desktop/repos/test/hfk/TECHNICAL_SPEC.md) under Australian healthcare regulations (**ACSQHC**, **TGA 5-Limb CDSS Exemption**, **Privacy Act 1988 / APPs**).

---

## Phase 1: Minimal Zero-Dependency Runtime, SQLite Store & PDF Extraction
- [x] **1.1 Zero-Package Native Node TypeScript Setup (`package.json`, `tsconfig.json`)** — Runs directly on Node built-in TypeScript + `node:sqlite` (`0` external npm dependencies, `<100ms` startup).
- [x] **1.2 Fetch & Extract 13 Official Australian Hospital Protocol PDFs (`data/protocols/`)** — Downloaded and indexed real PDFs across **Queensland Health Rural & Remote (5)**, **NSW Health (3)**, and **WA Country Health Service (5)**.
- [x] **1.3 Minimal SQLite + FTS5 Schema & Seed (`src/db.ts`)** — Pre-loaded 3 hospitals, 3 synthetic demo doctors (no sign-ups), credential vaults, permissions, onboarding docs, and explicit dependency edges.

## Phase 2: Pluggable `Jev` / `Decisions API` + Hybrid RAG Engine (`src/ai.ts`)
- [x] **2.1 Pluggable System-1 Decision Router** — Live switcher supporting `calibrated-hybrid` (instant local), `typesafe-jev` (`jev-latest`), `gemini-decision-1`, `gemini-2.5-flash`, and `openai-decisions`.
- [x] **2.2 Smallest Remaining Gap Mapper & Form Auto-Fill** — Maps shared evidence (`"supports Req A and Req B"`), missing items (`Req C`), and reviewer equivalence checks (`Req D`) with calibrated probabilities.
- [x] **2.3 2-Stage Hybrid RAG + `Jev` Protocol Probability Reranker** — Stage 1 SQLite `FTS5 BM25` recall (`<10ms`) + Stage 2 `Jev` probability calibration.

## Phase 3: Centralized Two-Sided Access, Isolation & Governance API (`src/server.ts`)
- [x] **3.1 Verified Permission-to-Apply Gate** — Doctors can view open hospitals when unassigned, but `POST /api/doctor/:id/apply` blocks (`403`) any application lacking hospital-granted permission.
- [x] **3.2 Hospital Available Doctors Pool** — Hospitals view unassigned doctors and grant verified permission to apply in 1 click.
- [x] **3.3 Single-Hospital Tenant Isolation ("In One → Cannot View Others")** — Once approved/placed in a hospital (`active_hospital_id != null`), all other hospitals and cross-hospital protocol routes are hidden and blocked (`403`).
- [x] **3.4 Mandatory ACSQHC Human Sign-Off & Expertise PDF Auto-Provisioning** — Human reviewer resolves equivalences, signs off, activates hospital placement, and automatically provisions expertise-matched PDFs.
- [x] **3.5 Consequences-of-a-Change Dependency Engine** — Requirement and protocol edits trace downstream applications, onboarding docs, workflows, and clinicians for review **without auto-revoking privileges**.
- [x] **3.6 TGA CDSS Limb 5 & Privacy Act APP 3/11 Guardrails** — Inline verbatim hospital PDF streaming, 10-digit identifier query scrubber, synthetic demo personas, and append-only `audit_logs`.

## Phase 4: Minimal, Low-Text, No-Signup Dual Portal UI (`public/`)
- [x] **4.1 Instant Top Switcher (`Doctor View` ↔ `Hospital View`)** — Zero sign-ups or login walls; switch doctors, hospitals, and AI engines in 1 click.
- [x] **4.2 Clean Doctor View** — Credential vault, Hospital list with permission badges, Smallest Remaining Gap panel, and isolated Shift Protocol Search + embedded PDF viewer.
- [x] **4.3 Clean Hospital View** — 3 scannable tabs: *Available Doctors*, *15-Min AI Review Queue*, and *Protocols & Change Impact*.

## Phase 5: End-to-End Automated Verification (`src/verify.ts`)
- [x] **5.1 Automated 7-Suite Verification (`npm test`)** — Verified bootstrap, single-hospital isolation (`403`), permission-to-apply (`403` → `200`), Smallest-Gap shared evidence mapping, ACSQHC human check & PDF auto-provisioning, RAG+Jev ranking + PHI scrubbing + verbatim `%PDF-` streaming, and non-destructive dependency change tracking.
