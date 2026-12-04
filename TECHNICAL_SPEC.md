# Technical Specification: RuralPass AI — Rural Credentialling & Clinical Protocol Portal

> **Hackathon MVP Implementation Note:** To keep the build ultra-minimal, readable, and zero-bloat with **no sign-up walls**, the MVP runs directly on **Node.js built-in TypeScript (`node src/server.ts`) + native `node:sqlite` (`FTS5 BM25`) + a clean Vanilla SPA (`public/index.html`, `public/app.js`, `public/styles.css`)** with **0 external npm dependencies**, implementing all core data models, access/isolation rules, pluggable `Jev` / `Decisions API` adapters, and Australian regulatory guardrails specified below.

## 1. System Overview

**RuralPass AI** is a dual-sided healthcare governance and clinical protocol platform built for rural Australian doctors and public rural health services. It eliminates repetitive manual administration across two tightly linked workflows:

1. **15-Minute Fast-Track Credentialling (Two-Sided Portal + Permission Gate + Dual-AI + Human Gate):**
   - **Centralized Two-Sided Discovery:** Available (unassigned) doctors can browse registered hospitals and open scopes; registered hospitals can browse the **Available Doctors Directory** (filtering by specialty, verified vault readiness, and Ahpra status) and issue **Verified Application Permissions** (invites or signed recruitment tokens).
   - **Permission-to-Apply Verification Gate:** A doctor **cannot** initiate or submit an application to a hospital unless the backend verifies an active `application_permissions` grant (`GRANTED` via hospital invite or verified recruitment token) for `(doctorId, hospitalId)`.
   - **Single-Hospital Tenant Isolation ("In One -> Cannot View Others"):** Once a doctor is placed/approved in an active hospital (`doctors.active_hospital_id IS NOT NULL` / active `scope_grant`), strict server-side and UI isolation locks the doctor exclusively to that single hospital — hiding all other hospitals, applications, and cross-facility clinical protocols (`403 Forbidden` on any cross-hospital query) until the placement ends.
   - **Doctor Personal AI** extracts, validates, and maintains a portable vault of verified practitioner credentials (Ahpra registration, identity, medical indemnity, fellowship/procedural certificates, immunisations, referee confirmations).
   - **Hospital Credentialling AI** encodes each facility's credentialling requirements and application forms, cross-examines the doctor's evidence via a **System-1 Decision Model (`Jev` / `Decisions API`)**, auto-fills hospital forms with field-level provenance, and outputs a **Smallest Remaining Gap** action plan.
   - **Authorised Human Check:** A hospital delegate (DMS / CMO / Credentialling Officer) inspects the pre-filled packet, adjudicates any flagged equivalence questions, and grants a defined **Scope of Clinical Practice (SoCP)**.
2. **Expertise-Provisioned Clinical Protocol Hub (Hybrid RAG + `Jev` Probability Ranking):**
   - Upon credentialling approval, the doctor **automatically receives a curated pack of that hospital’s official clinical protocol PDFs** matched to their approved expertise/scope (e.g., *Emergency Medicine*, *Obstetrics & Maternity*, *Paediatrics*, *Critical Care*, *Rural Generalist*).
   - On shift, clinicians search across 1,000+ facility PDFs using a **2-Stage Hybrid RAG + `Jev` pipeline** that returns verbatim hospital PDFs ranked by **calibrated disease/protocol match probability** in `<300 ms`.
3. **Explicit Dependency Graph ("Consequences of a Change"):**
   - Connects `Documents`, `Requirements`, `Applications`, `Approvals (Scopes)`, `Onboarding Materials`, and `Clinical Protocols`.
   - Whenever a training requirement or clinical protocol changes, the system computes substantive diffs and flags affected applications, onboarding docs, workflows, and clinicians for **authorised human review** — never mutating clinical privileges automatically.

---

## 2. Architecture Diagram

```mermaid
flowchart TB
    subgraph Clients["Web Portal (Next.js App Router + TypeScript)"]
        DocUI["Doctor Portal\n• Portable Credential Vault\n• Smallest-Gap Tracker\n• Auto-Provisioned Protocol Hub\n• Shift Protocol Search + PDF Viewer"]
        HospUI["Hospital Governance Portal\n• Requirement & Form Builder\n• 15-Min AI Review Queue\n• Equivalence Adjudication\n• Change Impact & Protocol Diff Console"]
        BenchUI["Model Telemetry & Switcher\n• Live Speed vs Accuracy Toggle\n• Calibration & Latency Inspector"]
    end

    subgraph Core["Application Services (Next.js Server / API Routes)"]
        PersonalAI["Doctor Personal AI Service\nDocument OCR, Claim Extraction,\nExpiry & Ahpra Format Validation"]
        HospitalAI["Hospital Credentialling AI Service\nRequirement Mapping, Form Auto-Fill,\nSmallest Remaining Gap Engine"]
        ProtocolRAG["Protocol RAG + Auto-Provisioner\nStage 1: FTS5 BM25 + Vector Recall\nStage 2: Jev Probability Reranker"]
        DepGraph["Consequence-of-Change Engine\nDAG Traversal + Substantive Diff +\nNon-Automatic Review Flagging"]
        AuditGuard["Compliance & Guardrail Layer\nACSQHC Human Gate • TGA 5-Limb UI\nAPP 11 Audit Log • RBAC"]
    end

    subgraph Router["Pluggable Multi-Model AI Router (/lib/ai)"]
        Sys1["System-1 DecisionProvider\n(noul • choice • score)\n• TypeSafe jev-latest\n• Google gemini-decision-1\n• OpenAI gpt-6-luna\n• Calibrated Local/Flash Fallback"]
        Sys2["System-2 Extraction & Synthesis\n(OCR • Form Fill • Diff Summary)\n• gemini-2.5-flash (Default)\n• gemini-2.5-pro (High Accuracy)\n• OpenAI / Anthropic Adapters"]
        Embed["EmbeddingProvider\n• gemini-embedding-001\n• Local/Deterministic TF-IDF Fallback"]
    end

    subgraph Storage["Persistence Layer"]
        DB[("SQLite + Drizzle ORM\n• Users, Hospitals, Scopes\n• Documents & Extracted Claims\n• Requirements & Applications\n• Dependency Edges & Impact Flags\n• FTS5 Index + Vector Blobs\n• Immutable Audit Logs")]
        FS[("Local PDF Store\n/data/protocols/{hospital}/*.pdf\n/data/uploads/synthetic_docs/*")]
    end

    DocUI & HospUI & BenchUI --> Core
    PersonalAI & HospitalAI --> Sys1 & Sys2
    ProtocolRAG --> Embed & Sys1
    DepGraph --> Sys1 & Sys2
    Core --> AuditGuard --> DB & FS
```

---

## 3. Tech Stack & Pluggable Model Architecture

### 3.1 Core Stack
- **Framework:** Next.js 15+ (App Router, TypeScript, React Server Components + Route Handlers)
- **Database & Search:** SQLite (`better-sqlite3`) + **Drizzle ORM** + **SQLite FTS5** (BM25 lexical medical search) + typed Float32 vector cosine similarity in-process (sub-5ms over 5,000 chunks; zero external infrastructure required for hackathon portability, easily swappable to Postgres `pgvector`).
- **PDF Processing & Viewing:** `pdf-parse` / `pdfjs-dist` for text, page-boundary, and heading ingestion; native embedded PDF viewer with `#page=N` deep-linking so clinicians always inspect the verbatim hospital document (TGA CDSS Limb 5).
- **Styling & UI:** Tailwind CSS + accessible clinical high-contrast UI components, probability calibration meters, side-by-side PDF evidence viewer, and dependency impact graph visualizer.

### 3.2 Pluggable AI Provider Layer (`/src/lib/ai/`)
To support benchmarking **speed vs. accuracy tradeoffs** across System-1 decision models and System-2 multimodal models without touching business logic, all AI calls pass through three strict TypeScript interfaces:

```typescript
// 1. System-1 Decision Model Interface (0 prose tokens, calibrated probabilities)
export type DecisionQuestion =
  | { type: "noul"; instructions: string }
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  | { type: "score"; instructions: string; criteria: string[] };

export interface DecisionAnswer {
  type: "noul" | "choice" | "score";
  probability?: number;                    // For noul: P(true) in [0, 1]
  choice?: string;                         // For choice: top key
  distribution?: Record<string, number>;   // Normalized probabilities per option/level
  expectedScore?: number;                  // For score: normalized [0, 1] weighted score
  confidence: number;
}

export interface DecisionBatchResult {
  provider: "typesafe-jev" | "gemini-decision-1" | "openai-decisions" | "gemini-structured-fallback";
  model: string;
  latencyMs: number;
  answers: Record<string, DecisionAnswer>;
}

export interface DecisionProvider {
  evaluate(input: {
    stateText: string;
    attachments?: Array<{ mimeType: string; dataBase64: string }>;
    questions: Record<string, DecisionQuestion>;
  }): Promise<DecisionBatchResult>;
}
```

#### Supported Provider Adapters Out-of-the-Box
| Role | Adapter ID | Underlying Model / Endpoint | Strength / Tradeoff |
| :--- | :--- | :--- | :--- |
| **System-1 Decision** | `typesafe-jev` | `jev-latest` (`POST https://api.typesafe.ai/v1/system-one`) | Ultra-fast (`70–250 ms`), best pure text/JSON calibrated probabilities |
| **System-1 Decision** | `gemini-decision` | `gemini-decision-1` (`client.decisions.create`) | Native multimodal PDF/image support + up to 1,000 questions/pass |
| **System-1 Decision** | `openai-decisions` | `gpt-6-luna` (`/v1/decisions`) | Drop-in cross-vendor comparison |
| **System-1 Fallback** | `gemini-flash-calibrated` | `gemini-2.5-flash` (JSON Schema + logprob/rubric calibration) + deterministic hybrid scorer | Works with a single standard `GEMINI_API_KEY` or offline demo mode |
| **System-2 Extraction** | `gemini-flash` / `gemini-pro` | `gemini-2.5-flash` (speed) or `gemini-2.5-pro` (complex handwriting/multi-page diffs) | Extracts OCR fields, fills hospital forms, summarizes protocol diffs |

Every inference logs `{ provider, model, latencyMs, questionCount, timestamp }` so users can switch models live in the **Model Benchmark Bar** and compare latency vs. ranking/verification precision.

---

## 4. Detailed Subsystem Design

### 4.1 Dual-AI Credentialling & "Smallest Remaining Gap" Engine

#### Step 1: Doctor Personal AI (Credential Vault Ingestion)
When a doctor uploads documents (e.g., *Ahpra Certificate*, *Medical Indemnity Policy*, *FACRRM Fellowship*, *ALS2 Certificate*, *WA Neonatal Resuscitation*, *Immunisation History*, *CV*), the Personal AI:
1. Extracts structured `CredentialClaim` records via System-2 Vision/PDF extraction:
   - `claimType` (`ahpra_registration`, `indemnity_insurance`, `fellowship`, `life_support_cert`, `procedural_log`, `immunisation`, `id_document`, `referee`)
   - `issuer`, `identifier` (e.g., `MED0001984210`), `issueDate`, `expiryDate`, `coverageAmountAud`, `scopeTags`, `conditions`, and `sourceSnippet` + page number.
2. Runs deterministic sanity checks (expiry dates vs. shift start date, Ahpra ID format `^[A-Z]{3}\d{10}$`, minimum $20M AUD indemnity threshold).

#### Step 2: Hospital Criteria AI & Similarity/Equivalence Matrix
Each hospital defines a **Credentialling Package** (e.g., *WACHS Rural Generalist — Emergency & Obstetrics Locum*) composed of atomic `HospitalRequirement` rows and a structured `HospitalFormTemplate`.
When a doctor initiates an application:
1. A batched **System-1 Decision Call** evaluates every `(Requirement_j, CandidateEvidence_i)` pair:
   - `q_{j}_direct`: `noul` — *"Does the provided evidence strictly and unambiguously satisfy every condition of Requirement j (including recency and scope)?"*
   - `q_{j}_equiv`: `score` — `["No_Relation", "Partial_Overlap", "Substantially_Equivalent_Needs_DMS_Decision", "Exact_Match"]`
2. **Smallest Remaining Gap Classifier** maps each requirement $R_j$ using calibrated probability thresholds:

| Classification | Condition | Doctor-Facing Message | Reviewer-Facing View |
| :--- | :--- | :--- | :--- |
| **`SATISFIED`** | $P_{\text{direct}} \ge 0.85$ AND deterministic date/limit rules pass | *"Certificate X supports Requirements A and B."* | Green verified badge + 1-click source PDF highlight |
| **`EQUIVALENCE_REVIEW`** | $0.45 \le P_{\text{direct}} < 0.85$ OR `score == Substantially_Equivalent` | *"Your existing document may support Requirement D, but an authorised reviewer must decide whether it is equivalent."* | Side-by-side comparison + `[Approve as Equivalent]` / `[Request Specific Cert]` buttons |
| **`ACTION_REQUIRED` (Gap)** | $\max P_{\text{direct}} < 0.45$ | *"Requirement C still needs a clinical referee confirmation (<12 months)."* | Flagged blocking gap (cannot sign off unless provisional waiver recorded with reason) |

3. **Auto-Fill Hospital Application Form:** System-2 maps verified `CredentialClaim` values directly into the hospital's bespoke form schema (Personal Details, Ahpra Registration, Indemnity Policy #, Qualifications, Requested Scope of Practice, Declarations), cutting 3–5 hours of manual form-filling down to a **2-minute doctor review + signature** and a **10-minute hospital human check**.

---

### 4.2 Hybrid RAG + `Jev` Clinical Protocol Engine & Auto-Provisioning

#### Ingestion & Indexing Pipeline (`/scripts/index-protocols.ts`)
1. Reads all hospital PDFs from `/data/protocols/{hospital_slug}/*.pdf` and `manifest.json`.
2. Extracts full text per page, detects clinical section headers (e.g., *Red Flags*, *Immediate Management*, *Antibiotic Dosing*, *Retrieval / Escalation Criteria*), and chunks by page/section (`~600–900 tokens` with `120 token` overlap) while keeping a document-level summary card per PDF.
3. Populates:
   - `protocols` table (metadata, `hospitalId`, `version`, `sha256`, `expertiseTags`, `diseaseKeywords`, `filePath`, `sourceUrl`).
   - `protocol_chunks` + `protocol_chunks_fts` (SQLite FTS5 virtual table with Porter + medical token preservation).
   - Dense embeddings (`gemini-embedding-001` 768-d float32 vectors, with deterministic BM25+TF-IDF fallback when offline).

#### Expertise-Matched Auto-Provisioning on Approval
When an authorised hospital reviewer clicks **Approve Credentialling & Grant Scope**:
1. The doctor's approved `ScopeOfPracticeGrant` records their approved `expertiseTags` (e.g., `["Emergency Medicine", "Obstetrics & Maternity", "Rural Generalist"]`) at `hospitalId`.
2. An event hook queries all active `protocols` for `hospitalId` matching those `expertiseTags` (and runs `Jev` `noul` relevance verification for custom scopes), immediately creating `doctor_protocol_entitlements` rows.
3. The doctor's dashboard unlocks their **Hospital Shift Protocol Pack**, grouped by clinical urgency and specialty, ready for instant shift lookup.

#### Real-Time Shift Query Pipeline (`POST /api/protocols/search`)
Given `{ query, hospitalId, doctorScopeTags }`:
1. **Stage 1 — Hybrid Candidate Recall (`<15 ms`):**
   - Runs SQLite FTS5 `BM25` across `title`, `diseaseKeywords`, and `protocol_chunks_fts` **strictly scoped to `hospitalId`** (preventing cross-hospital protocol mix-ups!).
   - Computes cosine similarity against `protocol_chunks` embeddings.
   - Combines via Reciprocal Rank Fusion (`RRF`) to select the **Top-15 candidate protocols** (with their highest-scoring page/snippet).
2. **Stage 2 — `Jev` / `Decisions API` Calibrated Probability Ranking (`~100–250 ms`):**
   - Sends a single batched System-1 Decision request with one `noul` + one `score` question per candidate PDF:
     - `noul`: *"A rural clinician at {hospitalName} is managing '{query}'. Is protocol '{title}' ({snippet}) the direct, authoritative clinical guideline for this presentation?"*
     - `score`: `["Unrelated", "Background_Reference", "Adjunct_Or_Escalation_Policy", "Primary_Acute_Protocol"]`
   - Sorts protocols by calibrated probability $P_{\text{match}} = 0.65 \cdot P_{\text{noul}} + 0.35 \cdot E[\text{score}]$, displaying:
     - Exact **Match Probability %** (e.g., `96.4% Primary Protocol`, `78.1% Escalation Policy`)
     - Matched **Page Anchor & Verbatim Excerpt**
     - Instant **Official PDF Drawer** opened to `#page=N`.

---

### 4.3 "Consequences of a Change" Dependency Graph Engine

#### Graph Data Model
All governance relationships are stored explicitly in `dependency_edges`:

| `sourceType` | `edgeType` | `targetType` | Meaning |
| :--- | :--- | :--- | :--- |
| `credential_document` | `EVIDENCES` | `requirement_evaluation` | Certificate backs a specific check |
| `requirement_evaluation` | `SATISFIES` | `hospital_requirement` | Check satisfies hospital rule vN |
| `hospital_requirement` | `GATES` | `scope_grant` | Rule is required to hold clinical privilege |
| `hospital_requirement` | `REFERENCED_BY` | `onboarding_material` | Onboarding guide quotes this rule |
| `clinical_protocol` | `APPLIES_TO_SCOPE` | `scope_grant` | Doctor's approved scope uses this PDF |
| `clinical_protocol` | `REFERENCED_BY` | `clinical_workflow` | Escalation/triage workflow depends on PDF |

#### Change Propagation Rules
1. **When a Hospital Updates a Training/Credentialling Requirement (`PATCH /api/hospitals/:id/requirements/:reqId`):**
   - Creates a new immutable version (`version + 1`) and preserves the prior version.
   - Traverses `dependency_edges` to collect:
     1. **In-flight Applications** (`status IN ('draft', 'submitted', 'in_review')`) -> flags `NEEDS_REASSESSMENT` and re-runs `Jev` gap evaluation against existing doctor vault documents (checking if an existing uploaded doc already satisfies the new rule!).
     2. **Onboarding Materials** referencing the requirement -> flags `STALE_REFERENCE` with exact section text.
     3. **Approved Doctors** (`scope_grant.status == 'active'`) -> creates `ChangeImpactItem` (`targetType = 'doctor_scope'`, `action = 'AUTHORISED_REVIEW_AND_NOTIFY'`). **Active privileges remain untouched until an authorised human reviewer acts.**
2. **When a Hospital Publishes a Revised Protocol PDF (`POST /api/hospitals/:id/protocols/:protoId/versions`):**
   - System-2 extracts structured clinical changes between `v_old` and `v_new` (e.g., antibiotic regimen change, vasopressor concentration update, new escalation trigger).
   - `Jev` (`score` + `noul`) classifies change materiality (`Editorial_Formatting`, `Minor_Clarification`, `Substantive_Clinical_Change`, `Critical_Safety_Update`).
   - Flags affected clinical workflows, onboarding packs, and all doctors credentialed in that scope with a **Substantive Diff Card** requiring acknowledgement/review.

---

## 5. Database Schema (SQLite + Drizzle ORM)

```sql
-- Core Actors
CREATE TABLE hospitals (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,            -- 'qld-rural', 'nsw-rural', 'wa-country'
  name TEXT NOT NULL,
  state TEXT NOT NULL,                  -- 'QLD', 'NSW', 'WA'
  facility_level TEXT NOT NULL,         -- e.g. 'Level 2/3 Rural & Remote Network'
  created_at TEXT NOT NULL
);

CREATE TABLE doctors (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  ahpra_number TEXT NOT NULL,           -- Synthetic e.g. 'MED0009482711'
  primary_specialty TEXT NOT NULL,      -- e.g. 'Rural Generalist (FACRRM)'
  expertise_tags_json TEXT NOT NULL,    -- JSON array of clinical domains
  availability_status TEXT NOT NULL DEFAULT 'available', -- 'available' | 'placed'
  active_hospital_id TEXT REFERENCES hospitals(id),      -- When non-null, strict tenant isolation applies!
  is_synthetic_demo INTEGER DEFAULT 1,
  created_at TEXT NOT NULL
);

-- Permission-to-Apply Verification Gate (Hospital -> Doctor Invite or Recruitment Token)
CREATE TABLE application_permissions (
  id TEXT PRIMARY KEY,
  hospital_id TEXT NOT NULL REFERENCES hospitals(id),
  doctor_id TEXT REFERENCES doctors(id), -- Bound directly on invite or claimed via recruitment code
  permission_code TEXT UNIQUE NOT NULL,  -- e.g. 'WACHS-RG-2026-8841'
  allowed_scopes_json TEXT NOT NULL,
  status TEXT NOT NULL,                  -- 'active' | 'used' | 'revoked' | 'expired'
  granted_by TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Doctor Portable Credential Vault
CREATE TABLE credential_documents (
  id TEXT PRIMARY KEY,
  doctor_id TEXT NOT NULL REFERENCES doctors(id),
  doc_type TEXT NOT NULL,               -- 'ahpra_cert', 'indemnity', 'fellowship', 'als2', 'neonatal_resus', 'id_passport', 'immunisation', 'referee'
  file_name TEXT NOT NULL,
  file_path TEXT NOT NULL,
  extracted_claims_json TEXT NOT NULL,  -- Structured OCR output from Personal AI
  issued_at TEXT,
  expires_at TEXT,
  verified_format INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);

-- Hospital Requirements & Forms
CREATE TABLE hospital_requirements (
  id TEXT PRIMARY KEY,
  hospital_id TEXT NOT NULL REFERENCES hospitals(id),
  code TEXT NOT NULL,                   -- e.g. 'REQ-A', 'REQ-B'
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL,               -- 'registration', 'indemnity', 'training', 'references', 'identity'
  required_for_scopes_json TEXT NOT NULL,
  is_mandatory INTEGER DEFAULT 1,
  version INTEGER DEFAULT 1,
  active INTEGER DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE onboarding_materials (
  id TEXT PRIMARY KEY,
  hospital_id TEXT NOT NULL REFERENCES hospitals(id),
  title TEXT NOT NULL,
  section_excerpt TEXT NOT NULL,
  linked_requirement_ids_json TEXT NOT NULL,
  linked_protocol_ids_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Credentialling Applications & Smallest-Gap Evaluations
CREATE TABLE applications (
  id TEXT PRIMARY KEY,
  doctor_id TEXT NOT NULL REFERENCES doctors(id),
  hospital_id TEXT NOT NULL REFERENCES hospitals(id),
  requested_scopes_json TEXT NOT NULL,
  status TEXT NOT NULL,                 -- 'draft', 'ai_fast_tracked', 'awaiting_human_signoff', 'approved', 'changes_requested'
  auto_filled_form_json TEXT NOT NULL,
  readiness_score REAL NOT NULL,
  ai_provider_used TEXT NOT NULL,
  ai_latency_ms INTEGER NOT NULL,
  submitted_at TEXT,
  reviewed_by_name TEXT,
  reviewed_by_role TEXT,
  review_notes TEXT,
  approved_at TEXT
);

CREATE TABLE requirement_evaluations (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id),
  requirement_id TEXT NOT NULL REFERENCES hospital_requirements(id),
  requirement_version INTEGER NOT NULL,
  supporting_doc_ids_json TEXT NOT NULL,
  gap_status TEXT NOT NULL,             -- 'SATISFIED', 'EQUIVALENCE_REVIEW', 'MISSING_GAP', 'EXPIRED'
  jev_probability REAL NOT NULL,        -- Calibrated [0.0, 1.0]
  doctor_explanation TEXT NOT NULL,
  reviewer_prompt TEXT,
  human_decision TEXT,                  -- NULL | 'ACCEPTED' | 'ACCEPTED_EQUIVALENT' | 'REJECTED'
  human_decided_by TEXT,
  human_decided_at TEXT
);

-- Approved Scopes of Clinical Practice
CREATE TABLE scope_grants (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id),
  doctor_id TEXT NOT NULL REFERENCES doctors(id),
  hospital_id TEXT NOT NULL REFERENCES hospitals(id),
  approved_scopes_json TEXT NOT NULL,
  status TEXT NOT NULL,                 -- 'active', 'flagged_for_review' (NEVER auto-revoked!)
  granted_by TEXT NOT NULL,
  granted_at TEXT NOT NULL,
  valid_until TEXT NOT NULL
);

-- Clinical Protocols & RAG Index
CREATE TABLE protocols (
  id TEXT PRIMARY KEY,
  hospital_id TEXT NOT NULL REFERENCES hospitals(id),
  title TEXT NOT NULL,
  version TEXT NOT NULL,
  file_path TEXT NOT NULL,
  source_url TEXT NOT NULL,
  expertise_tags_json TEXT NOT NULL,
  disease_keywords_json TEXT NOT NULL,
  page_count INTEGER NOT NULL,
  summary TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  active INTEGER DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE protocol_chunks (
  id TEXT PRIMARY KEY,
  protocol_id TEXT NOT NULL REFERENCES protocols(id),
  hospital_id TEXT NOT NULL REFERENCES hospitals(id),
  page_number INTEGER NOT NULL,
  section_heading TEXT,
  content TEXT NOT NULL,
  embedding_json TEXT                   -- Float array for cosine similarity
);

-- Explicit Dependency Graph & Change Impact Flagging
CREATE TABLE dependency_edges (
  id TEXT PRIMARY KEY,
  hospital_id TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  edge_type TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE change_events (
  id TEXT PRIMARY KEY,
  hospital_id TEXT NOT NULL REFERENCES hospitals(id),
  trigger_type TEXT NOT NULL,           -- 'REQUIREMENT_UPDATED' | 'PROTOCOL_UPDATED'
  trigger_entity_id TEXT NOT NULL,
  old_summary TEXT NOT NULL,
  new_summary TEXT NOT NULL,
  substantive_diff_json TEXT NOT NULL,
  materiality_level TEXT NOT NULL,      -- 'EDITORIAL' | 'MINOR' | 'SUBSTANTIVE' | 'CRITICAL'
  jev_materiality_score REAL NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE change_impact_flags (
  id TEXT PRIMARY KEY,
  change_event_id TEXT NOT NULL REFERENCES change_events(id),
  affected_type TEXT NOT NULL,          -- 'application' | 'onboarding_material' | 'doctor_scope' | 'clinical_workflow'
  affected_id TEXT NOT NULL,
  affected_label TEXT NOT NULL,
  consequence_reason TEXT NOT NULL,
  recommended_action TEXT NOT NULL,
  review_status TEXT NOT NULL DEFAULT 'PENDING_AUTHORISED_REVIEW',
  resolved_by TEXT,
  resolved_at TEXT
);

-- APP 11 & ACSQHC Immutable Audit Trail
CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  actor_type TEXT NOT NULL,             -- 'doctor' | 'hospital_reviewer' | 'ai_system_1' | 'ai_system_2'
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
```

---

## 6. Regulatory & Clinical Safety Guardrails Matrix

| Requirement | Source Standard / Law | Concrete Technical Enforcement in Build |
| :--- | :--- | :--- |
| **Mandatory Human Final Check** | ACSQHC Credentialling & SoCP Guide | Database constraint & API guard: `scope_grants` can **only** be inserted by an authenticated Hospital Reviewer action (`reviewed_by_name`, `reviewed_by_role` non-null); AI endpoints can never set `applications.status = 'approved'`. |
| **No Automatic Privilege Revocation** | ACSQHC Natural Justice & Governance | `change_events` handler strictly writes to `change_impact_flags` (`PENDING_AUTHORISED_REVIEW`) and leaves `scope_grants.status` intact until human decision. |
| **Verbatim Guideline Display & Logic Transparency** | TGA SaMD CDSS Exemption — Limb 5 | Protocol search UI displays the **official hospital PDF** inline with page jump (`#page=N`), source health service badge, publication version, and transparent `Jev` probability breakdown; AI never generates synthetic treatment orders. |
| **Non-Replacement of Clinical Judgment** | TGA SaMD CDSS Exemption — Limbs 1, 3, 4 | Persistent clinical governance header on all protocol views stating protocols are facility reference documents requiring independent clinician judgment. |
| **Zero Patient Health Information (PHI)** | Privacy Act 1988 — APP 3 Data Minimisation | Protocol search rejects/warns on identifiable patient names or Medicare numbers (`\b\d{10}\b` input scrubber) so shift searches stay clinical-presentation-only. |
| **AI Transparency & Auditability** | Privacy Act APP 1 & APP 11 / OAIC AI Guide | Every AI verification, form auto-fill field, probability score, model name, and human override is recorded in `audit_logs` and inspectable in the UI. |
| **Synthetic Practitioner Demo Data** | Hackathon Privacy Safeguard | Seeded doctors use synthetic identities (`TEST-DEMO` watermarked PDFs and non-assignable `MED000999XXXX` IDs). |
| **Verified Permission-to-Apply Gate** | NSW/QLD/WA Recruitment & APP 6 Governance | `POST /api/applications` verifies a valid `application_permissions` row (hospital invite from Available Doctors pool or verified recruitment token) before allowing a doctor to apply (`403` otherwise). |
| **Active-Hospital Tenant Isolation** | APP 11 Access Control & Clinical Safety | When `doctors.active_hospital_id` is set (doctor is active/placed in a hospital), `GET /api/hospitals`, `GET /api/protocols`, and UI navigation strictly hide and reject (`403`) every other hospital on the platform. |

---

## 7. API Endpoints Overview

- `POST /api/doctors/register` & `POST /api/doctors/:id/documents` — Register doctor, upload credential PDFs/certificates, run **Personal AI** claim extraction.
- `POST /api/hospitals/register` & `GET /api/hospitals/:id/requirements` — Register/configure hospital credentialling requirements & forms.
- `POST /api/applications` — Run **Dual-AI Cross-Check + `Jev` Smallest Remaining Gap** evaluation + auto-fill hospital form (`<5s` end-to-end).
- `POST /api/applications/:id/review` — **Authorised Human Reviewer** adjudicates equivalence items, approves Scope of Clinical Practice, and triggers **Expertise PDF Auto-Provisioning**.
- `GET /api/doctors/:id/protocols` — Returns auto-provisioned hospital clinical protocol PDFs grouped by the doctor's approved scope.
- `POST /api/protocols/search` — **2-Stage Hybrid RAG + `Jev`** probability-ranked protocol search within the selected hospital (`returns latency breakdown + page anchors`).
- `GET /api/protocols/:id/file` — Streams the verbatim local hospital PDF (`Content-Type: application/pdf`) for embedded viewing.
- `PATCH /api/hospitals/:id/requirements/:reqId` & `POST /api/hospitals/:id/protocols/:protoId/update` — Mutates a requirement or protocol and runs the **Consequences-of-a-Change Dependency Graph** analyzer.
- `GET /api/settings/models` & `POST /api/settings/models` — Switch active `DecisionProvider` (`typesafe-jev` | `gemini-decision-1` | `openai-decisions` | `gemini-flash-calibrated`) and `ExtractionProvider` for live accuracy/speed benchmarking.
