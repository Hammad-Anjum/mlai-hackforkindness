import assert from "node:assert/strict";
import { Readable } from "node:stream";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

// Run verification against an isolated temp SQLite database so workspace demo DB stays pristine
process.env.RURALPASS_DB = path.join(os.tmpdir(), `ruralpass_verify_${Date.now()}.db`);

const { handleRequest } = await import("./server.ts");

async function callApi(
  method: string,
  urlPath: string,
  body?: unknown
): Promise<{ status: number; json: any; raw: Buffer; contentType: string }> {
  const bodyBuf = body !== undefined ? Buffer.from(JSON.stringify(body), "utf-8") : Buffer.alloc(0);
  const reqStream = Readable.from(bodyBuf.length ? [bodyBuf] : []) as unknown as http.IncomingMessage;
  reqStream.method = method;
  reqStream.url = urlPath;
  reqStream.headers = { "content-type": "application/json" };

  let status = 200;
  let contentType = "";
  const outChunks: Buffer[] = [];

  await new Promise<void>((resolve) => {
    const res = {
      writeHead(code: number, headers?: Record<string, string>) {
        status = code;
        contentType = headers?.["Content-Type"] || headers?.["content-type"] || "";
        return this;
      },
      end(chunk?: Buffer | string) {
        if (chunk) outChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        resolve();
      },
      write(chunk: Buffer | string) {
        outChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        return true;
      },
      on() {
        return this;
      },
      once() {
        return this;
      },
      emit() {
        return true;
      },
    } as unknown as http.ServerResponse;

    void handleRequest(reqStream, res);
  });

  const raw = Buffer.concat(outChunks);
  let json: any = null;
  if (contentType.includes("application/json")) {
    json = JSON.parse(raw.toString("utf-8"));
  }
  return { status, json, raw, contentType };
}

console.log("1. Testing No-Signup Dual Bootstrap, Static Assets & Demo Credential PDFs...");
const indexHtml = await callApi("GET", "/");
assert.equal(indexHtml.status, 200);
assert.ok(indexHtml.raw.toString("utf-8").includes("RuralPass"));
const appJs = await callApi("GET", "/app.js");
assert.equal(appJs.status, 200);
assert.ok(!appJs.raw.toString("utf-8").includes("prompt("), "UI must not contain raw window.prompt() calls");

const demoCredPdf = await callApi("GET", "/demo-credentials/ahpra_liam.pdf");
assert.equal(demoCredPdf.status, 200);
assert.equal(demoCredPdf.raw.subarray(0, 5).toString("ascii"), "%PDF-");

const boot = await callApi("GET", "/api/bootstrap");
assert.equal(boot.status, 200);
assert.equal(boot.json.hospitals.length, 3);
assert.equal(boot.json.doctors.length, 3);

console.log("2. Testing Single-Hospital Isolation for Placed Doctor (Dr. Sarah Chen @ WACHS)...");
const sarahView = await callApi("GET", "/api/doctor/doc-sarah");
assert.equal(sarahView.status, 200);
assert.equal(sarahView.json.isolated, true);
assert.equal(sarahView.json.visibleHospitals.length, 1);
assert.equal(sarahView.json.visibleHospitals[0].id, "wa-country");
assert.ok(sarahView.json.protocols.length >= 4);

assert.equal((await callApi("GET", "/api/doctor/doc-sarah/hospital/qld-rural")).status, 403);
assert.equal((await callApi("POST", "/api/doctor/doc-sarah/apply", { hospitalId: "qld-rural" })).status, 403);
assert.equal((await callApi("POST", "/api/doctor/doc-sarah/request-permission", { hospitalId: "nsw-rural" })).status, 403);

console.log("3. Testing Permission-to-Apply Verification Gate & Two-Sided Request Flow...");
const liamNoPerm = await callApi("POST", "/api/doctor/doc-liam/apply", { hospitalId: "nsw-rural" });
assert.equal(liamNoPerm.status, 403);

const liamReqAccess = await callApi("POST", "/api/doctor/doc-liam/request-permission", { hospitalId: "nsw-rural" });
assert.equal(liamReqAccess.status, 200);

const nswView1 = await callApi("GET", "/api/hospital/nsw-rural");
const liamInNsw = nswView1.json.doctorsDirectory.find((d: any) => d.id === "doc-liam");
assert.equal(liamInNsw.requestedAccessHere, true, "Hospital must see doctor's permission request");

const grantPriya = await callApi("POST", "/api/hospital/nsw-rural/grant-permission", { doctorId: "doc-priya" });
assert.equal(grantPriya.status, 200);
const priyaApply = await callApi("POST", "/api/doctor/doc-priya/apply", { hospitalId: "nsw-rural" });
assert.equal(priyaApply.status, 200);

console.log("4. Testing Dual-AI + Jev 'Smallest Remaining Gap' & Real PDF Upload Extraction...");
const liamApply = await callApi("POST", "/api/doctor/doc-liam/apply", { hospitalId: "qld-rural" });
assert.equal(liamApply.status, 200);
const gapByCode = Object.fromEntries(liamApply.json.gaps.map((g: any) => [g.req_code, g]));
assert.equal(gapByCode["Req A"].status, "SATISFIED");
assert.equal(gapByCode["Req B"].status, "SATISFIED");
assert.ok(gapByCode["Req A"].message.includes("Req A and Req B"));
assert.equal(gapByCode["Req C"].status, "MISSING");
assert.equal(gapByCode["Req D"].status, "EQUIVALENCE");

// Test real Base64 PDF drop upload -> Personal AI parses PDF stream & closes Req C!
const sampleRefBytes = fs.readFileSync(
  path.join(process.cwd(), "data/demo_credentials/sample_referee_confirmation.pdf")
);
const uploadRes = await callApi("POST", "/api/doctor/doc-liam/documents", {
  fileName: "cairns_supervisor_referee.pdf",
  fileBase64: sampleRefBytes.toString("base64"),
});
assert.equal(uploadRes.status, 200);
assert.equal(uploadRes.json.docType, "referee", "Personal AI must extract referee type from real PDF bytes");
const uploadedPdfCheck = await callApi("GET", uploadRes.json.pdfUrl);
assert.equal(uploadedPdfCheck.status, 200);
assert.equal(uploadedPdfCheck.raw.subarray(0, 5).toString("ascii"), "%PDF-");

console.log("5. Testing ACSQHC Mandatory Human Check & Expertise PDF Auto-Provisioning...");
const appId = liamApply.json.applicationId;
assert.equal(
  (await callApi("POST", `/api/hospital/qld-rural/applications/${appId}/approve`, { allowProvisionalWaiver: false })).status,
  422,
  "Still blocked until Req D equivalence is decided by human reviewer"
);

const qldView = await callApi("GET", "/api/hospital/qld-rural");
const liamAppOnHosp = qldView.json.applications.find((a: any) => a.id === appId);
const reqCEval = liamAppOnHosp.evaluations.find((e: any) => e.req_code === "Req C");
assert.equal(reqCEval.status, "SATISFIED", "Uploaded referee PDF must automatically satisfy Req C");

const reqDEval = liamAppOnHosp.evaluations.find((e: any) => e.req_code === "Req D");
await callApi("POST", `/api/hospital/qld-rural/evaluations/${reqDEval.id}/decide`, { decision: "APPROVED_EQUIVALENT" });

const finalApprove = await callApi("POST", `/api/hospital/qld-rural/applications/${appId}/approve`, {
  reviewerName: "Dr. Helen Vance",
});
assert.equal(finalApprove.status, 200);
assert.equal(finalApprove.json.provisionedCount, 5);

const liamAfterApprove = await callApi("GET", "/api/doctor/doc-liam");
assert.equal(liamAfterApprove.json.isolated, true);
assert.equal(liamAfterApprove.json.visibleHospitals.length, 1);
assert.equal(liamAfterApprove.json.protocols.length, 5);

console.log("6. Testing Hybrid RAG (FTS5 BM25 + Page Deep-Link) + Jev Ranking + PHI Scrubber...");
const searchVasopressor = await callApi("POST", "/api/doctor/doc-sarah/protocols/search", {
  query: "septic shock peripheral vasopressor noradrenaline 2948172635",
});
assert.equal(searchVasopressor.status, 200);
assert.ok(searchVasopressor.json.phiWarning);
assert.equal(searchVasopressor.json.results[0].id, "wachs-peripheral-vasopressor");

const searchNeo = await callApi("POST", "/api/doctor/doc-liam/protocols/search", {
  query: "neonatal resuscitation newborn positive pressure ventilation",
});
assert.equal(searchNeo.status, 200);
assert.equal(searchNeo.json.results[0].id, "qld-qcg-neonatal-resus");

assert.equal(
  (await callApi("POST", "/api/doctor/doc-liam/protocols/search", { query: "sepsis", hospitalId: "wa-country" })).status,
  403
);

const pdfRes = await callApi("GET", "/protocols/qld-rural/qld_rural_adult_sepsis_pathway.pdf");
assert.equal(pdfRes.status, 200);
assert.equal(pdfRes.raw.subarray(0, 5).toString("ascii"), "%PDF-");

console.log("7. Testing 'Consequences of a Change' on BOTH Requirements & Protocols...");
const nswChange = await callApi("POST", "/api/hospital/nsw-rural/change", {
  entityType: "requirement",
  entityId: "nsw-rural-req-d",
  newText: "Mandatory ALS2 + Advanced Rural Paediatric Airway recertification within 12 months.",
});
assert.equal(nswChange.status, 200);
assert.ok(nswChange.json.impactsCount >= 2);

const waProtoChange = await callApi("POST", "/api/hospital/wa-country/change", {
  entityType: "protocol",
  entityId: "wachs-peripheral-vasopressor",
  newText: "Updated escalation: mandatory senior telehealth consult within 30 minutes of peripheral noradrenaline start.",
});
assert.equal(waProtoChange.status, 200);
assert.ok(waProtoChange.json.impactsCount >= 2, "Protocol change must trace both affected workflow and provisioned doctor");

const sarahAfterProtoChange = await callApi("GET", "/api/doctor/doc-sarah");
assert.equal(sarahAfterProtoChange.json.isolated, true, "Privileges must NEVER be auto-revoked on protocol/requirement change");
assert.ok(sarahAfterProtoChange.json.impactAlerts.length >= 1);

console.log("\n✅ ALL 7 EXPANDED END-TO-END SUITES (INCL. REAL PDF UPLOAD, PAGE RAG & NO-PROMPT UI) PASSED!");
