import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const DATA_DIR = path.join(process.cwd(), "data");
const DB_PATH = process.env.RURALPASS_DB || path.join(DATA_DIR, "ruralpass.db");
const PROTOCOLS_JSON = path.join(DATA_DIR, "protocols", "indexed_protocols.json");

let dbInstance: DatabaseSync | null = null;

export function uid(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
}

export function getDb(): DatabaseSync {
  if (!dbInstance) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    dbInstance = new DatabaseSync(DB_PATH);
    dbInstance.exec("PRAGMA journal_mode = WAL;");
    initAndSeed(dbInstance, false);
  }
  return dbInstance;
}

export function resetDb(): void {
  const db = getDb();
  initAndSeed(db, true);
}

export function logAudit(actor: string, action: string, target: string, detail: unknown): void {
  const db = getDb();
  db.prepare(
    "INSERT INTO audit_logs (id, actor, action, target, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(uid("aud"), actor, action, target, JSON.stringify(detail), new Date().toISOString());
}

function initAndSeed(db: DatabaseSync, forceReset: boolean): void {
  if (forceReset) {
    db.exec(`
      DROP TABLE IF EXISTS protocol_pages_fts;
      DROP TABLE IF EXISTS protocol_fts;
      DROP TABLE IF EXISTS impact_flags;
      DROP TABLE IF EXISTS change_events;
      DROP TABLE IF EXISTS dependencies;
      DROP TABLE IF EXISTS doctor_protocols;
      DROP TABLE IF EXISTS protocols;
      DROP TABLE IF EXISTS onboarding_docs;
      DROP TABLE IF EXISTS evaluations;
      DROP TABLE IF EXISTS applications;
      DROP TABLE IF EXISTS requirements;
      DROP TABLE IF EXISTS permission_requests;
      DROP TABLE IF EXISTS permissions;
      DROP TABLE IF EXISTS documents;
      DROP TABLE IF EXISTS doctors;
      DROP TABLE IF EXISTS hospitals;
      DROP TABLE IF EXISTS settings;
      DROP TABLE IF EXISTS audit_logs;
    `);
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

    CREATE TABLE IF NOT EXISTS hospitals (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      short_name TEXT NOT NULL,
      state TEXT NOT NULL,
      urgent_need TEXT NOT NULL,
      reviewer_name TEXT NOT NULL,
      reviewer_role TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS doctors (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      ahpra_id TEXT NOT NULL,
      specialty TEXT NOT NULL,
      expertise_json TEXT NOT NULL,
      active_hospital_id TEXT REFERENCES hospitals(id)
    );

    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      doctor_id TEXT NOT NULL REFERENCES doctors(id),
      doc_type TEXT NOT NULL,
      title TEXT NOT NULL,
      issuer TEXT NOT NULL,
      expires_on TEXT NOT NULL,
      claims_summary TEXT NOT NULL,
      pdf_url TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS permissions (
      id TEXT PRIMARY KEY,
      hospital_id TEXT NOT NULL REFERENCES hospitals(id),
      doctor_id TEXT NOT NULL REFERENCES doctors(id),
      granted_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(hospital_id, doctor_id)
    );

    CREATE TABLE IF NOT EXISTS permission_requests (
      hospital_id TEXT NOT NULL REFERENCES hospitals(id),
      doctor_id TEXT NOT NULL REFERENCES doctors(id),
      created_at TEXT NOT NULL,
      PRIMARY KEY (hospital_id, doctor_id)
    );

    CREATE TABLE IF NOT EXISTS requirements (
      id TEXT PRIMARY KEY,
      hospital_id TEXT NOT NULL REFERENCES hospitals(id),
      code TEXT NOT NULL,
      title TEXT NOT NULL,
      rule_text TEXT NOT NULL,
      exact_doc_types_json TEXT NOT NULL,
      equiv_doc_types_json TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS onboarding_docs (
      id TEXT PRIMARY KEY,
      hospital_id TEXT NOT NULL REFERENCES hospitals(id),
      title TEXT NOT NULL,
      linked_req_id TEXT,
      linked_protocol_id TEXT
    );

    CREATE TABLE IF NOT EXISTS applications (
      id TEXT PRIMARY KEY,
      doctor_id TEXT NOT NULL REFERENCES doctors(id),
      hospital_id TEXT NOT NULL REFERENCES hospitals(id),
      status TEXT NOT NULL, -- 'in_review' | 'approved' | 'needs_reassessment'
      autofill_json TEXT NOT NULL,
      provider_used TEXT NOT NULL,
      latency_ms INTEGER NOT NULL,
      approved_by TEXT,
      approved_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(doctor_id, hospital_id)
    );

    CREATE TABLE IF NOT EXISTS evaluations (
      id TEXT PRIMARY KEY,
      application_id TEXT NOT NULL REFERENCES applications(id),
      requirement_id TEXT NOT NULL REFERENCES requirements(id),
      req_code TEXT NOT NULL,
      req_title TEXT NOT NULL,
      doc_title TEXT,
      doc_pdf_url TEXT,
      status TEXT NOT NULL, -- 'SATISFIED' | 'EQUIVALENCE' | 'MISSING'
      probability REAL NOT NULL,
      message TEXT NOT NULL,
      reviewer_decision TEXT -- NULL | 'APPROVED_EQUIVALENT' | 'REJECTED'
    );

    CREATE TABLE IF NOT EXISTS protocols (
      id TEXT PRIMARY KEY,
      hospital_id TEXT NOT NULL REFERENCES hospitals(id),
      title TEXT NOT NULL,
      version TEXT NOT NULL,
      local_path TEXT NOT NULL,
      source_url TEXT NOT NULL,
      expertise_json TEXT NOT NULL,
      keywords_json TEXT NOT NULL,
      page_count INTEGER NOT NULL,
      summary TEXT NOT NULL,
      workflow TEXT NOT NULL,
      key_excerpt TEXT NOT NULL,
      searchable_text TEXT NOT NULL
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS protocol_fts USING fts5(
      protocol_id UNINDEXED,
      hospital_id UNINDEXED,
      title,
      keywords,
      summary,
      searchable_text
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS protocol_pages_fts USING fts5(
      protocol_id UNINDEXED,
      hospital_id UNINDEXED,
      page_num UNINDEXED,
      page_text
    );

    CREATE TABLE IF NOT EXISTS doctor_protocols (
      doctor_id TEXT NOT NULL REFERENCES doctors(id),
      hospital_id TEXT NOT NULL REFERENCES hospitals(id),
      protocol_id TEXT NOT NULL REFERENCES protocols(id),
      matched_tag TEXT NOT NULL,
      PRIMARY KEY (doctor_id, protocol_id)
    );

    CREATE TABLE IF NOT EXISTS dependencies (
      id TEXT PRIMARY KEY,
      hospital_id TEXT NOT NULL,
      source_type TEXT NOT NULL,
      source_id TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      target_label TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS change_events (
      id TEXT PRIMARY KEY,
      hospital_id TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      entity_title TEXT NOT NULL,
      old_text TEXT NOT NULL,
      new_text TEXT NOT NULL,
      diff_summary TEXT NOT NULL,
      materiality TEXT NOT NULL,
      score REAL NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS impact_flags (
      id TEXT PRIMARY KEY,
      change_event_id TEXT NOT NULL REFERENCES change_events(id),
      hospital_id TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_label TEXT NOT NULL,
      action_needed TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'FLAGGED_FOR_REVIEW'
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT NOT NULL,
      detail_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  const existing = db.prepare("SELECT COUNT(*) as c FROM hospitals").get() as { c: number };
  if (existing.c > 0) return;

  const now = new Date().toISOString();
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(
    "decision_provider",
    process.env.DEFAULT_DECISION_PROVIDER || "calibrated-hybrid"
  );

  // 1. Seed 3 Australian Rural Health Services
  const hospitals = [
    {
      id: "qld-rural",
      name: "Queensland Health — Rural & Remote (Torres & Cape / Central West)",
      short_name: "QLD Rural & Remote",
      state: "QLD",
      urgent_need: "Rural Generalist Locum (ED + Obstetrics)",
      reviewer_name: "Dr. Helen Vance",
      reviewer_role: "Director of Medical Services (QLD RRCSU)",
    },
    {
      id: "nsw-rural",
      name: "NSW Health — Rural & Regional LHDs (Hunter New England / Western NSW)",
      short_name: "NSW Health Rural",
      state: "NSW",
      urgent_need: "Emergency & Paediatric VMO Cover",
      reviewer_name: "Dr. Marcus Bell",
      reviewer_role: "Chair, Rural Credentialling Committee (NSW)",
    },
    {
      id: "wa-country",
      name: "WA Country Health Service (WACHS — Kimberley / Pilbara)",
      short_name: "WA Country Health (WACHS)",
      state: "WA",
      urgent_need: "Remote ED, Critical Care & Maternity Cover",
      reviewer_name: "Dr. Fiona Kerr",
      reviewer_role: "Regional Medical Director (WACHS)",
    },
  ];
  const insHosp = db.prepare(
    "INSERT INTO hospitals (id, name, short_name, state, urgent_need, reviewer_name, reviewer_role) VALUES (?, ?, ?, ?, ?, ?, ?)"
  );
  for (const h of hospitals) {
    insHosp.run(h.id, h.name, h.short_name, h.state, h.urgent_need, h.reviewer_name, h.reviewer_role);
  }

  // 2. Seed 3 Synthetic Demo Doctors (NO sign-ups — switchable in 1 click!)
  const doctors = [
    {
      id: "doc-liam",
      name: "Dr. Liam O'Connor (DEMO)",
      ahpra_id: "MED0009914820",
      specialty: "Rural Generalist (FACRRM)",
      expertise: ["Emergency Medicine", "Obstetrics & Maternity", "Rural Generalist"],
      active_hospital_id: null,
    },
    {
      id: "doc-priya",
      name: "Dr. Priya Nair (DEMO)",
      ahpra_id: "MED0009941055",
      specialty: "Emergency & Paediatrics CMO",
      expertise: ["Emergency Medicine", "Paediatrics", "Critical Care"],
      active_hospital_id: null,
    },
    {
      id: "doc-sarah",
      name: "Dr. Sarah Chen (DEMO)",
      ahpra_id: "MED0009973312",
      specialty: "Rural Generalist — Procedural",
      expertise: ["Emergency Medicine", "Obstetrics & Maternity", "Critical Care", "Rural Generalist"],
      active_hospital_id: "wa-country",
    },
  ];
  const insDoc = db.prepare(
    "INSERT INTO doctors (id, name, ahpra_id, specialty, expertise_json, active_hospital_id) VALUES (?, ?, ?, ?, ?, ?)"
  );
  for (const d of doctors) {
    insDoc.run(d.id, d.name, d.ahpra_id, d.specialty, JSON.stringify(d.expertise), d.active_hospital_id);
  }

  // 3. Seed Portable Credential Vault Documents (with crisp synthetic demo PDFs!)
  const docs = [
    ["doc_l1", "doc-liam", "ahpra_fellowship", "Ahpra Specialist Reg + FACRRM Certificate", "Ahpra / ACRRM", "2027-09-30", "Specialist Rural Generalist MED0009914820, Unconditional, Emergency & Rural Scope", "/demo-credentials/ahpra_liam.pdf"],
    ["doc_l2", "doc-liam", "indemnity", "Medical Indemnity Policy ($20M Rural Procedural)", "Avant Mutual", "2027-06-30", "Policy #AV-99281-DEMO, $20,000,000 cover incl. Rural ED & Obstetrics", "/demo-credentials/indemnity_liam.pdf"],
    ["doc_l3", "doc-liam", "wa_neoresus", "WA Country Neonatal Resuscitation Certificate (2025)", "WA Health", "2027-03-15", "Interstate Neonatal Resuscitation & Intrapartum Airway Workshop", "/demo-credentials/wa_neoresus_liam.pdf"],

    ["doc_p1", "doc-priya", "ahpra_fellowship", "Ahpra General & Emergency Reg Certificate", "Ahpra", "2027-09-30", "Practitioner MED0009941055, Unconditional, Emergency & Paediatrics", "/demo-credentials/ahpra_priya.pdf"],
    ["doc_p2", "doc-priya", "indemnity", "Medical Indemnity Certificate ($20M)", "MDA National", "2027-08-01", "Policy #MDA-44102-DEMO, $20,000,000 Emergency & Acute Care", "/demo-credentials/indemnity_priya.pdf"],
    ["doc_p3", "doc-priya", "referee", "Clinical Supervisor Referee Confirmation (<12m)", "Cairns Base ED", "2027-05-01", "Verified clinical reference from Director of Emergency Medicine", "/demo-credentials/sample_referee_confirmation.pdf"],
    ["doc_p4", "doc-priya", "als2_paeds", "ALS2 & Advanced Paediatric Life Support (APLS)", "ARC Australia", "2027-11-20", "Certified Adult & Paediatric Resuscitation", "/demo-credentials/als2_priya.pdf"],

    ["doc_s1", "doc-sarah", "ahpra_fellowship", "Ahpra Specialist Reg + FACRRM Procedural", "Ahpra / ACRRM", "2027-09-30", "Practitioner MED0009973312, Unconditional", "/demo-credentials/ahpra_sarah.pdf"],
    ["doc_s2", "doc-sarah", "indemnity", "Medical Indemnity Policy ($20M Procedural)", "Avant Mutual", "2027-07-15", "Full procedural cover", "/demo-credentials/indemnity_liam.pdf"],
    ["doc_s3", "doc-sarah", "referee", "Senior DMS Referee Confirmation", "Broome Hospital", "2027-04-10", "Approved Rural Generalist reference", "/demo-credentials/sample_referee_confirmation.pdf"],
    ["doc_s4", "doc-sarah", "wa_neoresus", "WACHS Neonatal & Maternal Emergency Cert", "WA Health", "2027-09-01", "WACHS accredited", "/demo-credentials/wa_neoresus_liam.pdf"],
  ];
  const insVault = db.prepare(
    "INSERT INTO documents (id, doctor_id, doc_type, title, issuer, expires_on, claims_summary, pdf_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  );
  for (const row of docs) insVault.run(...row);

  // 4. Seed Hospital Requirements + Onboarding Materials
  const insReq = db.prepare(
    "INSERT INTO requirements (id, hospital_id, code, title, rule_text, exact_doc_types_json, equiv_doc_types_json, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  );
  const insOnb = db.prepare(
    "INSERT INTO onboarding_docs (id, hospital_id, title, linked_req_id, linked_protocol_id) VALUES (?, ?, ?, ?, ?)"
  );
  const insDep = db.prepare(
    "INSERT INTO dependencies (id, hospital_id, source_type, source_id, target_type, target_id, target_label) VALUES (?, ?, ?, ?, ?, ?, ?)"
  );

  for (const h of hospitals) {
    const rA = `${h.id}-req-a`;
    const rB = `${h.id}-req-b`;
    const rC = `${h.id}-req-c`;
    const rD = `${h.id}-req-d`;

    insReq.run(rA, h.id, "Req A", "Ahpra Registration & Primary Fellowship", "Current unconditional Ahpra registration + specialist/CMO qualification.", JSON.stringify(["ahpra_fellowship"]), JSON.stringify([]), 1);
    insReq.run(rB, h.id, "Req B", "Rural Procedural Scope & $20M Indemnity", "Active Australian medical indemnity insurance (>= $20M) covering rural acute care + verified registration.", JSON.stringify(["indemnity", "ahpra_fellowship"]), JSON.stringify([]), 1);
    insReq.run(rC, h.id, "Req C", "Recent Clinical Referee Confirmation", "Signed clinical referee confirmation from a supervising DMS/DEM within the past 12 months.", JSON.stringify(["referee"]), JSON.stringify([]), 1);

    if (h.id === "qld-rural") {
      insReq.run(rD, h.id, "Req D", "QLD Neonatal Resuscitation (QCG) Certificate", "Completion of Queensland Clinical Guidelines (QCG) Neonatal Resuscitation training within 24 months.", JSON.stringify(["qld_neoresus", "als2_paeds"]), JSON.stringify(["wa_neoresus"]), 1);
    } else if (h.id === "nsw-rural") {
      insReq.run(rD, h.id, "Req D", "ALS2 / Paediatric Resuscitation Certification", "Current ARC ALS2 or APLS certification within 3 years.", JSON.stringify(["als2_paeds"]), JSON.stringify(["wa_neoresus", "qld_neoresus"]), 1);
    } else {
      insReq.run(rD, h.id, "Req D", "WACHS Rural Maternal & Neonatal Emergency Cert", "WACHS-accredited neonatal & obstetric emergency training.", JSON.stringify(["wa_neoresus", "als2_paeds"]), JSON.stringify(["qld_neoresus"]), 1);
    }

    const onbId = `${h.id}-onb-1`;
    insOnb.run(onbId, h.id, `${h.short_name} Locum Orientation & Credentialling Guide v1.0`, rD, null);
    insDep.run(uid("dep"), h.id, "requirement", rD, "onboarding", onbId, `${h.short_name} Locum Orientation & Credentialling Guide v1.0`);
  }

  // 5. Seed Initial Permissions
  const insPerm = db.prepare(
    "INSERT INTO permissions (id, hospital_id, doctor_id, granted_by, created_at) VALUES (?, ?, ?, ?, ?)"
  );
  insPerm.run(uid("perm"), "qld-rural", "doc-liam", "Dr. Helen Vance (QLD RRCSU)", now);
  insPerm.run(uid("perm"), "wa-country", "doc-sarah", "Dr. Fiona Kerr (WACHS)", now);

  // Priya has requested access to NSW Health Rural (shows live badge on Hospital Available Doctors!)
  db.prepare("INSERT INTO permission_requests (hospital_id, doctor_id, created_at) VALUES (?, ?, ?)").run("nsw-rural", "doc-priya", now);

  // 6. Seed 13 Real Indexed Australian Hospital Protocol PDFs + Document & Per-Page FTS5 BM25
  const protocolsRaw = JSON.parse(fs.readFileSync(PROTOCOLS_JSON, "utf-8")) as Array<{
    id: string;
    hospital_slug: string;
    title: string;
    version: string;
    local_path: string;
    source_url: string;
    expertise_tags: string[];
    disease_keywords: string[];
    page_count: number;
    summary: string;
    workflow: string;
    key_excerpt: string;
    searchable_text: string;
    pages?: Array<{ page: number; text: string }>;
  }>;

  const insProto = db.prepare(`
    INSERT INTO protocols (id, hospital_id, title, version, local_path, source_url, expertise_json, keywords_json, page_count, summary, workflow, key_excerpt, searchable_text)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insFts = db.prepare(`
    INSERT INTO protocol_fts (protocol_id, hospital_id, title, keywords, summary, searchable_text)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const insPageFts = db.prepare(`
    INSERT INTO protocol_pages_fts (protocol_id, hospital_id, page_num, page_text)
    VALUES (?, ?, ?, ?)
  `);

  for (const p of protocolsRaw) {
    insProto.run(
      p.id,
      p.hospital_slug,
      p.title,
      p.version,
      p.local_path,
      p.source_url,
      JSON.stringify(p.expertise_tags),
      JSON.stringify(p.disease_keywords),
      p.page_count,
      p.summary,
      p.workflow,
      p.key_excerpt,
      p.searchable_text
    );
    insFts.run(p.id, p.hospital_slug, p.title, p.disease_keywords.join(" "), p.summary, p.searchable_text);
    for (const pg of p.pages || [{ page: 1, text: p.searchable_text }]) {
      insPageFts.run(p.id, p.hospital_slug, String(pg.page), pg.text);
    }
    insDep.run(uid("dep"), p.hospital_slug, "protocol", p.id, "workflow", `${p.id}-wf`, p.workflow);
  }

  // 7. Seed Sarah Chen's Approved Application + Auto-Provisioned WACHS Protocols + Dependency Edges
  db.prepare(`
    INSERT INTO applications (id, doctor_id, hospital_id, status, autofill_json, provider_used, latency_ms, approved_by, approved_at, created_at)
    VALUES (?, ?, ?, 'approved', ?, 'calibrated-hybrid', 12, ?, ?, ?)
  `).run(
    "app-sarah-wa",
    "doc-sarah",
    "wa-country",
    JSON.stringify({ practitioner: "Dr. Sarah Chen (DEMO)", ahpra: "MED0009973312", indemnity: "Avant $20M", facility: "WA Country Health Service" }),
    "Dr. Fiona Kerr (Regional Medical Director, WACHS)",
    now,
    now
  );

  insDep.run(uid("dep"), "wa-country", "requirement", "wa-country-req-d", "doctor_scope", "doc-sarah", "Dr. Sarah Chen (DEMO) — Active Scope at WACHS");

  const sarahTags = ["Emergency Medicine", "Obstetrics & Maternity", "Critical Care", "Rural Generalist"];
  const waProtos = protocolsRaw.filter((p) => p.hospital_slug === "wa-country");
  const insEnt = db.prepare("INSERT INTO doctor_protocols (doctor_id, hospital_id, protocol_id, matched_tag) VALUES (?, ?, ?, ?)");
  for (const p of waProtos) {
    const match = p.expertise_tags.find((t) => sarahTags.includes(t));
    if (match) {
      insEnt.run("doc-sarah", "wa-country", p.id, match);
      insDep.run(uid("dep"), "wa-country", "protocol", p.id, "doctor_scope", "doc-sarah", "Dr. Sarah Chen (DEMO) — Provisioned Protocol User");
    }
  }
}
