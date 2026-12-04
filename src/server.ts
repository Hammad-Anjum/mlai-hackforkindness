import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { getDb, resetDb, uid, logAudit } from "./db.ts";
import {
  evaluateCredentiallingGaps,
  rerankProtocolsWithJev,
  evaluateChangeMateriality,
  extractClaimsFromUploadedBuffer,
  type ProviderId,
  type DocRow,
  type ReqRow,
  type CandidateProtocol,
} from "./ai.ts";

const PUBLIC_DIR = path.join(process.cwd(), "public");
const PROTOCOLS_ROOT = path.join(process.cwd(), "data", "protocols");
const DEMO_CREDS_ROOT = path.join(process.cwd(), "data", "demo_credentials");
const UPLOADS_ROOT = path.join(process.cwd(), "data", "uploads");

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  const raw = Buffer.concat(chunks).toString("utf-8").trim();
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

function getActiveProvider(): ProviderId {
  const db = getDb();
  const row = db.prepare("SELECT value FROM settings WHERE key = 'decision_provider'").get() as { value: ProviderId } | undefined;
  return row?.value || "calibrated-hybrid";
}

function servePdfFromRoot(res: http.ServerResponse, rootDir: string, relPath: string): void {
  const safePath = path.normalize(path.join(rootDir, relPath));
  if (!safePath.startsWith(rootDir) || !fs.existsSync(safePath) || !fs.statSync(safePath).isFile()) {
    sendJson(res, 404, { error: "PDF file not found" });
    return;
  }
  res.writeHead(200, {
    "Content-Type": "application/pdf",
    "Content-Disposition": "inline",
  });
  fs.createReadStream(safePath).pipe(res);
}

async function refreshApplicationEvaluations(appId: string): Promise<void> {
  const db = getDb();
  const app = db.prepare("SELECT * FROM applications WHERE id = ?").get(appId) as
    | { id: string; doctor_id: string; hospital_id: string; status: string }
    | undefined;
  if (!app || app.status === "approved") return;

  const doctor = db.prepare("SELECT * FROM doctors WHERE id = ?").get(app.doctor_id) as {
    id: string;
    name: string;
    ahpra_id: string;
    specialty: string;
    expertise_json: string;
  };
  const hospital = db.prepare("SELECT * FROM hospitals WHERE id = ?").get(app.hospital_id) as { name: string };
  const docs = db.prepare("SELECT * FROM documents WHERE doctor_id = ?").all(doctor.id) as unknown as DocRow[];
  const reqs = db.prepare("SELECT * FROM requirements WHERE hospital_id = ? ORDER BY code ASC").all(app.hospital_id) as unknown as ReqRow[];

  const result = await evaluateCredentiallingGaps(doctor, hospital.name, docs, reqs, getActiveProvider());

  db.prepare("DELETE FROM evaluations WHERE application_id = ?").run(app.id);
  const insEval = db.prepare(`
    INSERT INTO evaluations (id, application_id, requirement_id, req_code, req_title, doc_title, doc_pdf_url, status, probability, message, reviewer_decision)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
  `);
  for (const g of result.gaps) {
    insEval.run(uid("ev"), app.id, g.requirement_id, g.req_code, g.req_title, g.doc_title, g.doc_pdf_url, g.status, g.probability, g.message);
  }
  db.prepare("UPDATE applications SET status = 'in_review', autofill_json = ?, provider_used = ?, latency_ms = ? WHERE id = ?").run(
    JSON.stringify(result.autofillForm),
    result.providerUsed,
    result.latencyMs,
    app.id
  );
}

export async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url || "/", "http://localhost");
  const pathname = url.pathname;
  const method = req.method || "GET";
  const db = getDb();

  try {
    // 0. Serve Verbatim Official Hospital Protocol PDFs & Synthetic Demo Credential PDFs
    if (method === "GET" && pathname.startsWith("/protocols/")) {
      return servePdfFromRoot(res, PROTOCOLS_ROOT, pathname.replace(/^\/protocols\//, ""));
    }
    if (method === "GET" && pathname.startsWith("/demo-credentials/")) {
      return servePdfFromRoot(res, DEMO_CREDS_ROOT, pathname.replace(/^\/demo-credentials\//, ""));
    }
    if (method === "GET" && pathname.startsWith("/uploads/")) {
      return servePdfFromRoot(res, UPLOADS_ROOT, pathname.replace(/^\/uploads\//, ""));
    }

    // 1. Bootstrap (Top Switcher State — NO sign-ups!)
    if (method === "GET" && pathname === "/api/bootstrap") {
      const doctors = db.prepare("SELECT id, name, specialty, active_hospital_id FROM doctors").all();
      const hospitals = db.prepare("SELECT id, short_name, name, state FROM hospitals").all();
      const auditCount = (db.prepare("SELECT COUNT(*) as c FROM audit_logs").get() as { c: number }).c;
      sendJson(res, 200, { doctors, hospitals, provider: getActiveProvider(), auditCount });
      return;
    }

    if (method === "POST" && pathname === "/api/settings/provider") {
      const body = await readBody(req);
      const provider = String(body.provider || "calibrated-hybrid") as ProviderId;
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('decision_provider', ?)").run(provider);
      logAudit("system", "SWITCH_AI_PROVIDER", provider, {});
      sendJson(res, 200, { provider });
      return;
    }

    if (method === "POST" && pathname === "/api/reset") {
      resetDb();
      sendJson(res, 200, { ok: true });
      return;
    }

    // 2. Doctor View API (Enforces Strict Single-Hospital Isolation!)
    const docViewMatch = pathname.match(/^\/api\/doctor\/([^/]+)$/);
    if (method === "GET" && docViewMatch) {
      const doctorId = docViewMatch[1];
      const doctor = db.prepare("SELECT * FROM doctors WHERE id = ?").get(doctorId) as
        | { id: string; name: string; ahpra_id: string; specialty: string; expertise_json: string; active_hospital_id: string | null }
        | undefined;
      if (!doctor) return sendJson(res, 404, { error: "Doctor not found" });

      const documents = db.prepare("SELECT * FROM documents WHERE doctor_id = ?").all(doctorId);

      // RULE: If doctor is placed in ONE hospital, they CANNOT view any other hospital!
      if (doctor.active_hospital_id) {
        const activeHospital = db.prepare("SELECT * FROM hospitals WHERE id = ?").get(doctor.active_hospital_id);
        const protocols = db
          .prepare(`
            SELECT p.*, dp.matched_tag
            FROM doctor_protocols dp
            JOIN protocols p ON p.id = dp.protocol_id
            WHERE dp.doctor_id = ? AND dp.hospital_id = ?
            ORDER BY p.title ASC
          `)
          .all(doctorId, doctor.active_hospital_id)
          .map((row: Record<string, unknown>) => ({
            ...row,
            matched_page: 1,
            expertise_tags: JSON.parse(String(row.expertise_json)),
            disease_keywords: JSON.parse(String(row.keywords_json)),
            pdf_url: "/" + String(row.local_path).replace(/^data\//, ""),
          }));

        const impactAlerts = db
          .prepare("SELECT * FROM impact_flags WHERE hospital_id = ? AND target_type IN ('doctor_scope', 'workflow') ORDER BY rowid DESC")
          .all(doctor.active_hospital_id);

        sendJson(res, 200, {
          doctor: { ...doctor, expertise: JSON.parse(doctor.expertise_json) },
          isolated: true,
          activeHospital,
          visibleHospitals: [activeHospital],
          documents,
          protocols,
          impactAlerts,
        });
        return;
      }

      // Available Doctor: Can see list of hospitals + permission status
      const allHospitals = db.prepare("SELECT * FROM hospitals").all() as Array<Record<string, unknown>>;
      const perms = new Set(
        (db.prepare("SELECT hospital_id FROM permissions WHERE doctor_id = ?").all(doctorId) as Array<{ hospital_id: string }>).map(
          (p) => p.hospital_id
        )
      );
      const reqPerms = new Set(
        (
          db.prepare("SELECT hospital_id FROM permission_requests WHERE doctor_id = ?").all(doctorId) as Array<{ hospital_id: string }>
        ).map((r) => r.hospital_id)
      );

      const visibleHospitals = allHospitals.map((h) => {
        const app = db
          .prepare("SELECT * FROM applications WHERE doctor_id = ? AND hospital_id = ?")
          .get(doctorId, String(h.id)) as Record<string, unknown> | undefined;
        const evaluations = app
          ? db.prepare("SELECT * FROM evaluations WHERE application_id = ? ORDER BY req_code ASC").all(String(app.id))
          : [];
        return {
          ...h,
          hasPermission: perms.has(String(h.id)),
          hasRequestedPermission: reqPerms.has(String(h.id)),
          application: app ? { ...app, autofill: JSON.parse(String(app.autofill_json)), evaluations } : null,
        };
      });

      sendJson(res, 200, {
        doctor: { ...doctor, expertise: JSON.parse(doctor.expertise_json) },
        isolated: false,
        activeHospital: null,
        visibleHospitals,
        documents,
        protocols: [],
        impactAlerts: [],
      });
      return;
    }

    // Explicit cross-hospital access check
    const docCrossCheck = pathname.match(/^\/api\/doctor\/([^/]+)\/hospital\/([^/]+)$/);
    if (method === "GET" && docCrossCheck) {
      const [, doctorId, targetHospitalId] = docCrossCheck;
      const doctor = db.prepare("SELECT active_hospital_id FROM doctors WHERE id = ?").get(doctorId) as
        | { active_hospital_id: string | null }
        | undefined;
      if (!doctor) return sendJson(res, 404, { error: "Doctor not found" });
      if (doctor.active_hospital_id && doctor.active_hospital_id !== targetHospitalId) {
        return sendJson(res, 403, {
          error: `Tenant Isolation Blocked: Doctor is currently placed at ${doctor.active_hospital_id} and cannot view ${targetHospitalId}.`,
        });
      }
      const hospital = db.prepare("SELECT * FROM hospitals WHERE id = ?").get(targetHospitalId);
      return sendJson(res, 200, { hospital });
    }

    // Doctor requests permission from a hospital (visible on Hospital's Available Doctors tab)
    const reqPermMatch = pathname.match(/^\/api\/doctor\/([^/]+)\/request-permission$/);
    if (method === "POST" && reqPermMatch) {
      const doctorId = reqPermMatch[1];
      const body = await readBody(req);
      const hospitalId = String(body.hospitalId || "");
      const doctor = db.prepare("SELECT active_hospital_id FROM doctors WHERE id = ?").get(doctorId) as
        | { active_hospital_id: string | null }
        | undefined;
      if (!doctor) return sendJson(res, 404, { error: "Doctor not found" });
      if (doctor.active_hospital_id) {
        return sendJson(res, 403, { error: "Active placement isolation: cannot contact other hospitals." });
      }
      db.prepare("INSERT OR IGNORE INTO permission_requests (hospital_id, doctor_id, created_at) VALUES (?, ?, ?)").run(
        hospitalId,
        doctorId,
        new Date().toISOString()
      );
      logAudit(doctorId, "REQUEST_PERMISSION", hospitalId, {});
      sendJson(res, 200, { ok: true });
      return;
    }

    // Upload Document to Doctor's Portable Vault (Supports Real Base64 PDF Drop OR Sample Presets!)
    const docUploadMatch = pathname.match(/^\/api\/doctor\/([^/]+)\/documents$/);
    if (method === "POST" && docUploadMatch) {
      const doctorId = docUploadMatch[1];
      const body = await readBody(req);

      let docType = String(body.docType || "referee");
      let title = String(body.title || "Clinical Supervisor Referee Confirmation (<12m)");
      let issuer = String(body.issuer || "Cairns Base Hospital ED");
      let summary = String(body.claimsSummary || "Verified recent rural clinical reference (<12 months)");
      let pdfUrl = String(body.pdfUrl || "/demo-credentials/sample_referee_confirmation.pdf");

      if (body.fileBase64 && body.fileName) {
        fs.mkdirSync(UPLOADS_ROOT, { recursive: true });
        const cleanName = `${Date.now()}_${String(body.fileName).replace(/[^a-zA-Z0-9._-]/g, "_")}`;
        const buf = Buffer.from(String(body.fileBase64), "base64");
        fs.writeFileSync(path.join(UPLOADS_ROOT, cleanName), buf);
        const parsed = extractClaimsFromUploadedBuffer(cleanName, buf);
        docType = parsed.docType;
        title = parsed.title;
        issuer = parsed.issuer;
        summary = parsed.claimsSummary;
        pdfUrl = cleanName.toLowerCase().endsWith(".pdf") ? `/uploads/${cleanName}` : "/demo-credentials/sample_referee_confirmation.pdf";
      }

      const id = uid("doc");
      db.prepare(
        "INSERT INTO documents (id, doctor_id, doc_type, title, issuer, expires_on, claims_summary, pdf_url) VALUES (?, ?, ?, ?, ?, '2027-12-01', ?, ?)"
      ).run(id, doctorId, docType, title, issuer, summary, pdfUrl);

      logAudit(doctorId, "UPLOAD_CREDENTIAL", id, { docType, title });

      const pendingApps = db
        .prepare("SELECT id FROM applications WHERE doctor_id = ? AND status != 'approved'")
        .all(doctorId) as Array<{ id: string }>;
      for (const a of pendingApps) await refreshApplicationEvaluations(a.id);

      sendJson(res, 200, { id, docType, title, pdfUrl });
      return;
    }

    // Doctor Fast-Track Apply (Enforces BOTH Single-Hospital Isolation AND Permission-to-Apply Verification!)
    const applyMatch = pathname.match(/^\/api\/doctor\/([^/]+)\/apply$/);
    if (method === "POST" && applyMatch) {
      const doctorId = applyMatch[1];
      const body = await readBody(req);
      const hospitalId = String(body.hospitalId || "");

      const doctor = db.prepare("SELECT * FROM doctors WHERE id = ?").get(doctorId) as
        | { id: string; name: string; ahpra_id: string; specialty: string; expertise_json: string; active_hospital_id: string | null }
        | undefined;
      if (!doctor) return sendJson(res, 404, { error: "Doctor not found" });

      if (doctor.active_hospital_id) {
        return sendJson(res, 403, {
          error: `Blocked: You are currently active at ${doctor.active_hospital_id} and cannot view or apply to other hospitals.`,
        });
      }

      const perm = db
        .prepare("SELECT * FROM permissions WHERE doctor_id = ? AND hospital_id = ?")
        .get(doctorId, hospitalId) as { id: string } | undefined;
      if (!perm) {
        logAudit(doctorId, "APPLY_BLOCKED_NO_PERMISSION", hospitalId, {});
        return sendJson(res, 403, {
          error: "Permission Verification Failed: This hospital has not granted you permission to apply yet.",
        });
      }

      const hospital = db.prepare("SELECT * FROM hospitals WHERE id = ?").get(hospitalId) as { id: string; name: string } | undefined;
      if (!hospital) return sendJson(res, 404, { error: "Hospital not found" });

      const docs = db.prepare("SELECT * FROM documents WHERE doctor_id = ?").all(doctorId) as unknown as DocRow[];
      const reqs = db.prepare("SELECT * FROM requirements WHERE hospital_id = ? ORDER BY code ASC").all(hospitalId) as unknown as ReqRow[];

      const evalRes = await evaluateCredentiallingGaps(doctor, hospital.name, docs, reqs, getActiveProvider());

      const existingApp = db
        .prepare("SELECT id FROM applications WHERE doctor_id = ? AND hospital_id = ?")
        .get(doctorId, hospitalId) as { id: string } | undefined;
      const appId = existingApp?.id || uid("app");

      if (existingApp) {
        db.prepare(
          "UPDATE applications SET status = 'in_review', autofill_json = ?, provider_used = ?, latency_ms = ? WHERE id = ?"
        ).run(JSON.stringify(evalRes.autofillForm), evalRes.providerUsed, evalRes.latencyMs, appId);
        db.prepare("DELETE FROM evaluations WHERE application_id = ?").run(appId);
      } else {
        db.prepare(`
          INSERT INTO applications (id, doctor_id, hospital_id, status, autofill_json, provider_used, latency_ms, created_at)
          VALUES (?, ?, ?, 'in_review', ?, ?, ?, ?)
        `).run(appId, doctorId, hospitalId, JSON.stringify(evalRes.autofillForm), evalRes.providerUsed, evalRes.latencyMs, new Date().toISOString());
      }

      const insEval = db.prepare(`
        INSERT INTO evaluations (id, application_id, requirement_id, req_code, req_title, doc_title, doc_pdf_url, status, probability, message, reviewer_decision)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
      `);
      const insDep = db.prepare(
        "INSERT INTO dependencies (id, hospital_id, source_type, source_id, target_type, target_id, target_label) VALUES (?, ?, 'requirement', ?, 'application', ?, ?)"
      );
      db.prepare("DELETE FROM dependencies WHERE target_type = 'application' AND target_id = ?").run(appId);

      for (const g of evalRes.gaps) {
        insEval.run(uid("ev"), appId, g.requirement_id, g.req_code, g.req_title, g.doc_title, g.doc_pdf_url, g.status, g.probability, g.message);
        insDep.run(uid("dep"), hospitalId, g.requirement_id, appId, `${doctor.name} — In-Review Application`);
      }

      logAudit("ai_system_1", "FAST_TRACK_EVALUATION", appId, {
        provider: evalRes.providerUsed,
        latencyMs: evalRes.latencyMs,
      });

      sendJson(res, 200, { applicationId: appId, ...evalRes });
      return;
    }

    const endPlaceMatch = pathname.match(/^\/api\/doctor\/([^/]+)\/end-placement$/);
    if (method === "POST" && endPlaceMatch) {
      const doctorId = endPlaceMatch[1];
      db.prepare("UPDATE doctors SET active_hospital_id = NULL WHERE id = ?").run(doctorId);
      logAudit(doctorId, "END_PLACEMENT", doctorId, {});
      sendJson(res, 200, { ok: true });
      return;
    }

    // Hybrid RAG (SQLite FTS5 BM25 + Per-Page Anchor) + Jev Probability Reranking
    const searchMatch = pathname.match(/^\/api\/doctor\/([^/]+)\/protocols\/search$/);
    if (method === "POST" && searchMatch) {
      const doctorId = searchMatch[1];
      const body = await readBody(req);
      const rawQuery = String(body.query || "").trim();
      const targetHospitalId = String(body.hospitalId || "");

      const doctor = db.prepare("SELECT * FROM doctors WHERE id = ?").get(doctorId) as
        | { active_hospital_id: string | null }
        | undefined;
      if (!doctor || !doctor.active_hospital_id) {
        return sendJson(res, 403, { error: "Clinical protocols unlock only after hospital credentialling approval." });
      }
      if (targetHospitalId && targetHospitalId !== doctor.active_hospital_id) {
        return sendJson(res, 403, { error: "Cross-hospital protocol search is strictly prohibited." });
      }

      const hospId = doctor.active_hospital_id;
      const hospital = db.prepare("SELECT name FROM hospitals WHERE id = ?").get(hospId) as { name: string };

      const phiScrubbed = /\b\d{10}\b/.test(rawQuery);
      const cleanQuery = rawQuery.replace(/\b\d{10}\b/g, "[REDACTED-ID]").trim();

      const ftsScores = new Map<string, number>();
      const bestPageMap = new Map<string, number>();

      if (cleanQuery) {
        const safeTokens = cleanQuery
          .replace(/[^a-zA-Z0-9\s]/g, " ")
          .split(/\s+/)
          .filter((w) => w.length >= 2)
          .map((w) => `${w}*`);
        if (safeTokens.length > 0) {
          const ftsExpr = safeTokens.join(" OR ");
          const ftsRows = db
            .prepare(
              "SELECT protocol_id, bm25(protocol_fts, 0.0, 0.0, 5.0, 4.0, 3.0, 1.0) as rank FROM protocol_fts WHERE protocol_fts MATCH ? AND hospital_id = ? ORDER BY rank LIMIT 15"
            )
            .all(ftsExpr, hospId) as Array<{ protocol_id: string; rank: number }>;
          ftsRows.forEach((r, idx) => {
            ftsScores.set(r.protocol_id, Math.max(0.35, 1 - idx * 0.12));
          });

          const pageRows = db
            .prepare(
              "SELECT protocol_id, page_num, bm25(protocol_pages_fts) as prank FROM protocol_pages_fts WHERE protocol_pages_fts MATCH ? AND hospital_id = ? ORDER BY prank LIMIT 30"
            )
            .all(ftsExpr, hospId) as Array<{ protocol_id: string; page_num: string }>;
          for (const pr of pageRows) {
            if (!bestPageMap.has(pr.protocol_id)) {
              bestPageMap.set(pr.protocol_id, Number(pr.page_num) || 1);
            }
          }
        }
      }

      const protoRows = db
        .prepare(`
          SELECT p.* FROM protocols p
          JOIN doctor_protocols dp ON dp.protocol_id = p.id
          WHERE dp.doctor_id = ? AND p.hospital_id = ?
        `)
        .all(doctorId, hospId) as Array<Record<string, unknown>>;

      const candidates: CandidateProtocol[] = protoRows.map((p) => ({
        id: String(p.id),
        title: String(p.title),
        version: String(p.version),
        local_path: String(p.local_path),
        source_url: String(p.source_url),
        expertise_tags: JSON.parse(String(p.expertise_json)) as string[],
        disease_keywords: JSON.parse(String(p.keywords_json)) as string[],
        page_count: Number(p.page_count),
        matched_page: bestPageMap.get(String(p.id)) ?? 1,
        summary: String(p.summary),
        workflow: String(p.workflow),
        key_excerpt: String(p.key_excerpt),
        bm25RankScore: ftsScores.get(String(p.id)) ?? 0.15,
      }));

      const ranked = await rerankProtocolsWithJev(cleanQuery, hospital.name, candidates, getActiveProvider());

      sendJson(res, 200, {
        phiWarning: phiScrubbed ? "Identifier scrubbed (Privacy Act APP 3 — clinical search only)." : null,
        providerUsed: ranked.providerUsed,
        latencyMs: ranked.latencyMs,
        results: ranked.results.map((r) => {
          const basePdf = "/" + r.local_path.replace(/^data\//, "");
          return {
            ...r,
            pdf_url: r.matched_page > 1 ? `${basePdf}#page=${r.matched_page}` : basePdf,
          };
        }),
      });
      return;
    }

    // 3. Hospital Side View API
    const hospViewMatch = pathname.match(/^\/api\/hospital\/([^/]+)$/);
    if (method === "GET" && hospViewMatch) {
      const hospitalId = hospViewMatch[1];
      const hospital = db.prepare("SELECT * FROM hospitals WHERE id = ?").get(hospitalId) as Record<string, unknown> | undefined;
      if (!hospital) return sendJson(res, 404, { error: "Hospital not found" });

      const allDocs = db.prepare("SELECT * FROM doctors").all() as Array<Record<string, unknown>>;
      const perms = new Set(
        (db.prepare("SELECT doctor_id FROM permissions WHERE hospital_id = ?").all(hospitalId) as Array<{ doctor_id: string }>).map(
          (p) => p.doctor_id
        )
      );
      const reqPerms = new Set(
        (
          db.prepare("SELECT doctor_id FROM permission_requests WHERE hospital_id = ?").all(hospitalId) as Array<{ doctor_id: string }>
        ).map((r) => r.doctor_id)
      );

      const doctorsDirectory = allDocs.map((d) => {
        const docCount = (db.prepare("SELECT COUNT(*) as c FROM documents WHERE doctor_id = ?").get(String(d.id)) as { c: number }).c;
        return {
          ...d,
          expertise: JSON.parse(String(d.expertise_json)),
          docCount,
          hasPermissionHere: perms.has(String(d.id)),
          requestedAccessHere: reqPerms.has(String(d.id)),
          isAvailable: !d.active_hospital_id,
        };
      });

      const appsRaw = db
        .prepare(`
          SELECT a.*, d.name as doctor_name, d.ahpra_id, d.specialty, d.expertise_json
          FROM applications a
          JOIN doctors d ON d.id = a.doctor_id
          WHERE a.hospital_id = ?
          ORDER BY a.created_at DESC
        `)
        .all(hospitalId) as Array<Record<string, unknown>>;

      const applications = appsRaw.map((a) => ({
        ...a,
        doctor_expertise: JSON.parse(String(a.expertise_json)),
        autofill: JSON.parse(String(a.autofill_json)),
        evaluations: db.prepare("SELECT * FROM evaluations WHERE application_id = ? ORDER BY req_code ASC").all(String(a.id)),
      }));

      const requirements = db.prepare("SELECT * FROM requirements WHERE hospital_id = ? ORDER BY code ASC").all(hospitalId);
      const protocols = (
        db.prepare("SELECT * FROM protocols WHERE hospital_id = ? ORDER BY title ASC").all(hospitalId) as Array<Record<string, unknown>>
      ).map((p) => ({
        ...p,
        expertise_tags: JSON.parse(String(p.expertise_json)),
        pdf_url: "/" + String(p.local_path).replace(/^data\//, ""),
      }));
      const changeEvents = (
        db.prepare("SELECT * FROM change_events WHERE hospital_id = ? ORDER BY created_at DESC").all(hospitalId) as Array<Record<string, unknown>>
      ).map((ce) => ({
        ...ce,
        impacts: db.prepare("SELECT * FROM impact_flags WHERE change_event_id = ?").all(String(ce.id)),
      }));

      sendJson(res, 200, {
        hospital,
        doctorsDirectory,
        applications,
        requirements,
        protocols,
        changeEvents,
      });
      return;
    }

    const grantPermMatch = pathname.match(/^\/api\/hospital\/([^/]+)\/grant-permission$/);
    if (method === "POST" && grantPermMatch) {
      const hospitalId = grantPermMatch[1];
      const body = await readBody(req);
      const doctorId = String(body.doctorId || "");
      const hospital = db.prepare("SELECT reviewer_name FROM hospitals WHERE id = ?").get(hospitalId) as { reviewer_name: string } | undefined;
      if (!hospital) return sendJson(res, 404, { error: "Hospital not found" });

      const doctor = db.prepare("SELECT active_hospital_id FROM doctors WHERE id = ?").get(doctorId) as
        | { active_hospital_id: string | null }
        | undefined;
      if (!doctor) return sendJson(res, 404, { error: "Doctor not found" });
      if (doctor.active_hospital_id) {
        return sendJson(res, 409, { error: "Doctor is already active in a hospital placement." });
      }

      db.prepare(
        "INSERT OR IGNORE INTO permissions (id, hospital_id, doctor_id, granted_by, created_at) VALUES (?, ?, ?, ?, ?)"
      ).run(uid("perm"), hospitalId, doctorId, hospital.reviewer_name, new Date().toISOString());
      db.prepare("DELETE FROM permission_requests WHERE hospital_id = ? AND doctor_id = ?").run(hospitalId, doctorId);

      logAudit(hospital.reviewer_name, "GRANT_APPLICATION_PERMISSION", doctorId, { hospitalId });
      sendJson(res, 200, { ok: true });
      return;
    }

    const evalDecideMatch = pathname.match(/^\/api\/hospital\/([^/]+)\/evaluations\/([^/]+)\/decide$/);
    if (method === "POST" && evalDecideMatch) {
      const [, hospitalId, evalId] = evalDecideMatch;
      const body = await readBody(req);
      const decision = String(body.decision || "APPROVED_EQUIVALENT");
      const hospital = db.prepare("SELECT reviewer_name FROM hospitals WHERE id = ?").get(hospitalId) as { reviewer_name: string };

      if (decision === "APPROVED_EQUIVALENT") {
        db.prepare(
          "UPDATE evaluations SET status = 'SATISFIED', reviewer_decision = 'APPROVED_EQUIVALENT', message = message || ' [Approved as Equivalent by ' || ? || ']' WHERE id = ?"
        ).run(hospital.reviewer_name, evalId);
      } else {
        db.prepare("UPDATE evaluations SET status = 'MISSING', reviewer_decision = 'REJECTED' WHERE id = ?").run(evalId);
      }
      logAudit(hospital.reviewer_name, "EQUIVALENCE_DECISION", evalId, { decision });
      sendJson(res, 200, { ok: true });
      return;
    }

    const approveMatch = pathname.match(/^\/api\/hospital\/([^/]+)\/applications\/([^/]+)\/approve$/);
    if (method === "POST" && approveMatch) {
      const [, hospitalId, appId] = approveMatch;
      const body = await readBody(req);
      const hospital = db.prepare("SELECT * FROM hospitals WHERE id = ?").get(hospitalId) as
        | { id: string; reviewer_name: string; reviewer_role: string }
        | undefined;
      if (!hospital) return sendJson(res, 404, { error: "Hospital not found" });

      const reviewerName = String(body.reviewerName || hospital.reviewer_name).trim();
      const allowProvisionalWaiver = Boolean(body.allowProvisionalWaiver);
      if (!reviewerName) {
        return sendJson(res, 422, { error: "ACSQHC Guardrail: Authorised human reviewer sign-off is mandatory." });
      }

      const app = db.prepare("SELECT * FROM applications WHERE id = ? AND hospital_id = ?").get(appId, hospitalId) as
        | { id: string; doctor_id: string }
        | undefined;
      if (!app) return sendJson(res, 404, { error: "Application not found" });

      const unresolved = db
        .prepare("SELECT * FROM evaluations WHERE application_id = ? AND status != 'SATISFIED'")
        .all(appId) as Array<{ req_code: string; status: string }>;

      if (unresolved.length > 0 && !allowProvisionalWaiver) {
        return sendJson(res, 422, {
          error: `Unresolved items (${unresolved.map((u) => u.req_code).join(", ")}). Resolve equivalence items, upload missing doc, or check Provisional Executive Waiver.`,
        });
      }

      const doctor = db.prepare("SELECT * FROM doctors WHERE id = ?").get(app.doctor_id) as {
        id: string;
        name: string;
        expertise_json: string;
      };
      const doctorTags = JSON.parse(doctor.expertise_json) as string[];

      const now = new Date().toISOString();
      db.prepare("UPDATE applications SET status = 'approved', approved_by = ?, approved_at = ? WHERE id = ?").run(
        `${reviewerName} (${hospital.reviewer_role})`,
        now,
        appId
      );

      db.prepare("UPDATE doctors SET active_hospital_id = ? WHERE id = ?").run(hospitalId, doctor.id);

      const hospProtos = db.prepare("SELECT * FROM protocols WHERE hospital_id = ?").all(hospitalId) as Array<{
        id: string;
        expertise_json: string;
      }>;
      const insEnt = db.prepare(
        "INSERT OR REPLACE INTO doctor_protocols (doctor_id, hospital_id, protocol_id, matched_tag) VALUES (?, ?, ?, ?)"
      );
      const insDep = db.prepare(
        "INSERT INTO dependencies (id, hospital_id, source_type, source_id, target_type, target_id, target_label) VALUES (?, ?, ?, ?, 'doctor_scope', ?, ?)"
      );

      let provisionedCount = 0;
      for (const p of hospProtos) {
        const pTags = JSON.parse(p.expertise_json) as string[];
        const match = pTags.find((t) => doctorTags.includes(t));
        if (match) {
          insEnt.run(doctor.id, hospitalId, p.id, match);
          insDep.run(uid("dep"), hospitalId, "protocol", p.id, doctor.id, `${doctor.name} — Provisioned Protocol User`);
          provisionedCount++;
        }
      }

      const reqs = db.prepare("SELECT id FROM requirements WHERE hospital_id = ?").all(hospitalId) as Array<{ id: string }>;
      for (const r of reqs) {
        insDep.run(uid("dep"), hospitalId, "requirement", r.id, doctor.id, `${doctor.name} — Active Credentialed Clinician`);
      }

      logAudit(reviewerName, "HUMAN_APPROVE_AND_PROVISION", appId, {
        doctorId: doctor.id,
        hospitalId,
        provisionedProtocols: provisionedCount,
      });

      sendJson(res, 200, { ok: true, provisionedCount });
      return;
    }

    const changeMatch = pathname.match(/^\/api\/hospital\/([^/]+)\/change$/);
    if (method === "POST" && changeMatch) {
      const hospitalId = changeMatch[1];
      const body = await readBody(req);
      const entityType = String(body.entityType || "requirement");
      const entityId = String(body.entityId || "");
      const newText = String(body.newText || "").trim();
      if (!newText) return sendJson(res, 400, { error: "Updated text is required" });

      let oldText = "";
      let entityTitle = "";

      if (entityType === "requirement") {
        const r = db.prepare("SELECT * FROM requirements WHERE id = ? AND hospital_id = ?").get(entityId, hospitalId) as
          | { code: string; title: string; rule_text: string }
          | undefined;
        if (!r) return sendJson(res, 404, { error: "Requirement not found" });
        oldText = r.rule_text;
        entityTitle = `${r.code}: ${r.title}`;
        db.prepare("UPDATE requirements SET rule_text = ?, version = version + 1 WHERE id = ?").run(newText, entityId);
      } else {
        const p = db.prepare("SELECT * FROM protocols WHERE id = ? AND hospital_id = ?").get(entityId, hospitalId) as
          | { title: string; key_excerpt: string }
          | undefined;
        if (!p) return sendJson(res, 404, { error: "Protocol not found" });
        oldText = p.key_excerpt;
        entityTitle = p.title;
        db.prepare("UPDATE protocols SET key_excerpt = ?, version = 'v2026.1-rev' WHERE id = ?").run(newText, entityId);
      }

      const mat = evaluateChangeMateriality(oldText, newText);
      const ceId = uid("chg");
      db.prepare(`
        INSERT INTO change_events (id, hospital_id, entity_type, entity_id, entity_title, old_text, new_text, diff_summary, materiality, score, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(ceId, hospitalId, entityType, entityId, entityTitle, oldText, newText, mat.diffSummary, mat.materiality, mat.score, new Date().toISOString());

      const deps = db
        .prepare("SELECT * FROM dependencies WHERE hospital_id = ? AND source_type = ? AND source_id = ?")
        .all(hospitalId, entityType, entityId) as Array<{ target_type: string; target_id: string; target_label: string }>;

      const insFlag = db.prepare(`
        INSERT INTO impact_flags (id, change_event_id, hospital_id, target_type, target_label, action_needed, status)
        VALUES (?, ?, ?, ?, ?, ?, 'FLAGGED_FOR_REVIEW')
      `);

      const seen = new Set<string>();
      for (const d of deps) {
        const key = `${d.target_type}:${d.target_label}`;
        if (seen.has(key)) continue;
        seen.add(key);

        let action = "Authorised reviewer check required";
        if (d.target_type === "application") {
          action = "Application flagged for reassessment against updated requirement";
          db.prepare("UPDATE applications SET status = 'needs_reassessment' WHERE id = ? AND status != 'approved'").run(d.target_id);
        } else if (d.target_type === "onboarding") {
          action = "Update onboarding manual section referencing prior rule";
        } else if (d.target_type === "doctor_scope") {
          action = "Notify clinician & queue authorised DMS review (Active privileges preserved)";
        } else if (d.target_type === "workflow") {
          action = "Review affected clinical escalation workflow against substantive protocol diff";
        }

        insFlag.run(uid("flg"), ceId, hospitalId, d.target_type, d.target_label, action);
      }

      logAudit("hospital_governance", "CHANGE_IMPACT_TRACED", ceId, { entityType, entityId, impactsCount: seen.size });
      sendJson(res, 200, { changeEventId: ceId, materiality: mat.materiality, impactsCount: seen.size });
      return;
    }

    // 4. Static Frontend Files (public/)
    const staticFile = pathname === "/" ? "index.html" : pathname.slice(1);
    const fullStaticPath = path.normalize(path.join(PUBLIC_DIR, staticFile));
    if (fullStaticPath.startsWith(PUBLIC_DIR) && fs.existsSync(fullStaticPath) && fs.statSync(fullStaticPath).isFile()) {
      const ext = path.extname(fullStaticPath);
      const mime =
        ext === ".html"
          ? "text/html; charset=utf-8"
          : ext === ".css"
            ? "text/css; charset=utf-8"
            : ext === ".js"
              ? "application/javascript; charset=utf-8"
              : "application/octet-stream";
      res.writeHead(200, { "Content-Type": mime });
      fs.createReadStream(fullStaticPath).pipe(res);
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : "Internal Server Error" });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 3000);
  const server = http.createServer((req, res) => {
    void handleRequest(req, res);
  });
  server.listen(port, () => {
    console.log(`RuralPass MVP running at http://localhost:${port}`);
  });
}
