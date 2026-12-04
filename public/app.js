const state = {
  mode: "doctor",
  doctors: [],
  hospitals: [],
  selectedDoctorId: "doc-liam",
  selectedHospitalId: "qld-rural",
  hospitalTab: "doctors",
  protocolQuery: "",
  protocolSearchData: null,
  lastHospitalData: null,
  editContext: null,
};

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showToast(msg, isError = false) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.className = isError ? "toast error" : "toast";
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.add("hidden"), 3400);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

async function init() {
  const boot = await api("/api/bootstrap");
  state.doctors = boot.doctors;
  state.hospitals = boot.hospitals;
  document.getElementById("providerSelect").value = boot.provider;
  syncActorDropdown();
  await render();
}

function syncActorDropdown() {
  const sel = document.getElementById("actorSelect");
  const lbl = document.getElementById("actorLabel");
  if (state.mode === "doctor") {
    lbl.textContent = "Doctor:";
    sel.innerHTML = state.doctors
      .map((d) => {
        const tag = d.active_hospital_id ? `Active @ ${d.active_hospital_id}` : "Available";
        return `<option value="${esc(d.id)}" ${d.id === state.selectedDoctorId ? "selected" : ""}>${esc(d.name)} — ${esc(tag)}</option>`;
      })
      .join("");
  } else {
    lbl.textContent = "Hospital:";
    sel.innerHTML = state.hospitals
      .map((h) => `<option value="${esc(h.id)}" ${h.id === state.selectedHospitalId ? "selected" : ""}>${esc(h.short_name)} (${esc(h.state)})</option>`)
      .join("");
  }
}

async function setMode(mode) {
  state.mode = mode;
  document.getElementById("btnModeDoctor").classList.toggle("active", mode === "doctor");
  document.getElementById("btnModeHospital").classList.toggle("active", mode === "hospital");
  const boot = await api("/api/bootstrap");
  state.doctors = boot.doctors;
  syncActorDropdown();
  await render();
}

async function onActorChange() {
  const val = document.getElementById("actorSelect").value;
  if (state.mode === "doctor") {
    state.selectedDoctorId = val;
    state.protocolQuery = "";
    state.protocolSearchData = null;
  } else {
    state.selectedHospitalId = val;
  }
  await render();
}

async function onProviderChange() {
  const provider = document.getElementById("providerSelect").value;
  await api("/api/settings/provider", { method: "POST", body: JSON.stringify({ provider }) });
  showToast(`AI engine: ${provider}`);
  if (state.protocolSearchData) await runProtocolSearch();
  else await render();
}

async function resetDemo() {
  await api("/api/reset", { method: "POST" });
  state.protocolQuery = "";
  state.protocolSearchData = null;
  showToast("Reset to clean starting state");
  await init();
}

function openPdf(url, title) {
  document.getElementById("pdfModalTitle").textContent = title;
  document.getElementById("pdfFrame").src = url;
  document.getElementById("pdfExternalLink").href = url;
  document.getElementById("pdfModal").classList.remove("hidden");
}

function closePdf() {
  document.getElementById("pdfFrame").src = "about:blank";
  document.getElementById("pdfModal").classList.add("hidden");
}

async function render() {
  if (state.mode === "doctor") await renderDoctor();
  else await renderHospital();
}

// ---------------- DOCTOR VIEW ----------------
async function renderDoctor() {
  const root = document.getElementById("appRoot");
  const data = await api(`/api/doctor/${state.selectedDoctorId}`);
  const doc = data.doctor;

  const docsHtml = data.documents
    .map(
      (d) => `
      <div class="list-row">
        <div>
          <strong>${esc(d.title)}</strong>
          <p>${esc(d.issuer)} · Exp ${esc(d.expires_on)}</p>
        </div>
        <div style="display:flex; gap:5px; align-items:center;">
          ${d.pdf_url ? `<button class="btn-ghost" onclick="openPdf('${esc(d.pdf_url)}', '${esc(d.title)}')">PDF</button>` : ""}
          <span class="badge badge-green">✓</span>
        </div>
      </div>`
    )
    .join("");

  const hasReferee = data.documents.some((d) => d.doc_type === "referee");

  const leftCol = `
    <div>
      <div class="card">
        <div class="card-header">
          <h2>${esc(doc.name)}</h2>
          <span class="badge ${data.isolated ? "badge-green" : "badge-neutral"}">${data.isolated ? "In Hospital" : "Available"}</span>
        </div>
        <p>Ahpra: <strong>${esc(doc.ahpra_id)}</strong> · ${esc(doc.specialty)}</p>
        <div class="pills">
          ${doc.expertise.map((t) => `<span class="badge badge-neutral">${esc(t)}</span>`).join("")}
        </div>
      </div>

      <div class="card">
        <div class="card-header" style="margin-bottom:6px;">
          <h3>Credential Vault (${data.documents.length})</h3>
          <span class="tag-subtle">Personal AI</span>
        </div>
        ${docsHtml}

        <div
          id="vaultDropzone"
          class="dropzone"
          onclick="document.getElementById('vaultFileInput').click()"
          ondragover="event.preventDefault(); this.classList.add('dragover')"
          ondragleave="this.classList.remove('dragover')"
          ondrop="handleFileDrop(event)"
        >
          📄 Drop credential PDF or click to upload
          <input id="vaultFileInput" type="file" accept=".pdf,.txt" class="hidden" onchange="handleFileSelect(event)" />
        </div>

        <div class="pills" style="margin-top:8px;">
          ${!hasReferee ? `<button class="btn-secondary" onclick="quickUploadSample('referee')">+ Sample Referee PDF</button>` : ""}
          <button class="btn-ghost" onclick="quickUploadSample('qld_neoresus')">+ Sample QCG NeoResus PDF</button>
        </div>
      </div>
    </div>
  `;

  // STATE A: Doctor is IN a hospital -> Single-Hospital Isolation + Auto-Provisioned PDFs
  if (data.isolated && data.activeHospital) {
    const h = data.activeHospital;
    const protos = state.protocolSearchData ? state.protocolSearchData.results : data.protocols;
    const searchMeta = state.protocolSearchData
      ? `<span class="tag-subtle">${esc(state.protocolSearchData.providerUsed)} · ${state.protocolSearchData.latencyMs}ms</span>`
      : `<span class="tag-subtle">${protos.length} scope-matched PDFs</span>`;

    const alertsHtml =
      data.impactAlerts && data.impactAlerts.length > 0
        ? `<div class="alert-banner">
            <strong>Change Notice:</strong> ${esc(data.impactAlerts[0].action_needed)}
           </div>`
        : "";

    const phiHtml =
      state.protocolSearchData && state.protocolSearchData.phiWarning
        ? `<div class="alert-banner">${esc(state.protocolSearchData.phiWarning)}</div>`
        : "";

    const protoListHtml = protos
      .map((p) => {
        const pct = p.probability !== undefined ? Math.round(p.probability * 100) : 92;
        const badgeCls = pct >= 78 ? "badge-green" : pct >= 48 ? "badge-amber" : "badge-neutral";
        const pageTag = p.matched_page && p.matched_page > 1 ? `p.${p.matched_page}/${p.page_count}` : `${p.page_count}p`;
        return `
        <div class="list-row" style="align-items:flex-start;">
          <div style="flex:1;">
            <div style="display:flex; align-items:center; gap:7px; flex-wrap:wrap;">
              <strong>${esc(p.title)}</strong>
              <span class="badge ${badgeCls}">${pct}% Match</span>
              <span class="tag-subtle">${esc(pageTag)}</span>
            </div>
            <p>${esc(p.key_excerpt || p.summary)}</p>
            <div class="pills">
              ${p.expertise_tags.map((t) => `<span class="badge badge-neutral">${esc(t)}</span>`).join("")}
            </div>
          </div>
          <button class="btn-primary" onclick="openPdf('${esc(p.pdf_url)}', '${esc(p.title)}')">
            ${p.matched_page && p.matched_page > 1 ? `View p.${p.matched_page}` : "View PDF"}
          </button>
        </div>`;
      })
      .join("");

    const quickChipsByHosp = {
      "qld-rural": [
        ["adult sepsis MRSA", "sepsis MRSA"],
        ["neonatal resuscitation HR <100", "neonatal resus"],
        ["anaphylaxis trauma pregnancy", "emergency / anaphylaxis"],
        ["resuscitation trolley airway", "resus trolley"],
      ],
      "nsw-rural": [
        ["snakebite antivenom PBI", "snakebite PBI"],
        ["paediatric sepsis ceftriaxone", "paediatric sepsis"],
        ["maternal sepsis postpartum fever", "maternal sepsis"],
      ],
      "wa-country": [
        ["septic shock peripheral vasopressor", "peripheral vasopressor"],
        ["imminent unplanned birth PPH", "unplanned birth PPH"],
        ["preterm labour nifedipine", "preterm labour"],
        ["GBS newborn sepsis prophylaxis", "maternal/newborn sepsis"],
      ],
    };
    const chips = (quickChipsByHosp[h.id] || quickChipsByHosp["wa-country"])
      .map(([q, label]) => `<button class="btn-ghost" onclick="quickQuery('${esc(q)}')">${esc(label)}</button>`)
      .join("");

    const rightCol = `
      <div>
        <div class="isolation-banner">
          <div>
            <strong>🔒 Active Hospital: ${esc(h.short_name)}</strong>
            <div style="font-size:12px; color:#115e59;">Other hospitals are hidden while you are active here.</div>
          </div>
          <button class="btn-ghost" onclick="endPlacement()">End Placement</button>
        </div>

        ${alertsHtml}
        ${phiHtml}

        <div class="card">
          <div class="card-header">
            <h2>Hospital Protocols (${esc(h.short_name)})</h2>
            ${searchMeta}
          </div>

          <div class="search-bar">
            <input
              id="protoSearchInput"
              type="text"
              placeholder="Search disease or protocol..."
              value="${esc(state.protocolQuery)}"
              onkeydown="if(event.key==='Enter') runProtocolSearch()"
            />
            <button class="btn-primary" onclick="runProtocolSearch()">Rank (Jev)</button>
            ${state.protocolQuery ? `<button class="btn-ghost" onclick="clearSearch()">Clear</button>` : ""}
          </div>

          <div class="pills" style="margin-bottom:10px;">${chips}</div>

          <div>${protoListHtml || "<p>No matching protocols.</p>"}</div>
        </div>
      </div>
    `;

    root.innerHTML = `<div class="grid-2">${leftCol}${rightCol}</div>`;
    return;
  }

  // STATE B: Available Doctor -> Hospital List + Permission Gate + Smallest Remaining Gap
  const hospCards = data.visibleHospitals
    .map((h) => {
      const permBadge = h.hasPermission
        ? `<span class="badge badge-green">✓ Permitted</span>`
        : h.hasRequestedPermission
          ? `<span class="badge badge-amber">⏳ Access Requested</span>`
          : `<span class="badge badge-red">🔒 Needs Permission</span>`;

      const reqBtn =
        !h.hasPermission && !h.hasRequestedPermission
          ? `<button class="btn-secondary" onclick="requestPermission('${esc(h.id)}')">Request Access</button>`
          : "";

      let appHtml = "";
      if (h.application) {
        const app = h.application;
        const statusChip =
          app.status === "needs_reassessment"
            ? `<span class="badge badge-amber">Rule Changed — Reassess</span>`
            : `<span class="badge badge-neutral">⏳ Human Check (${app.latency_ms}ms)</span>`;

        const evalRows = app.evaluations
          .map((ev) => {
            const cls = ev.status === "SATISFIED" ? "badge-green" : ev.status === "EQUIVALENCE" ? "badge-amber" : "badge-red";
            const label = ev.status === "SATISFIED" ? "Verified" : ev.status === "EQUIVALENCE" ? "Reviewer Check" : "Missing Gap";
            return `
              <div class="gap-row">
                <div><strong>${esc(ev.req_code)}:</strong> ${esc(ev.message)}</div>
                <span class="badge ${cls}">${label} · ${Math.round(ev.probability * 100)}%</span>
              </div>`;
          })
          .join("");

        const formEntries = Object.entries(app.autofill)
          .map(([k, v]) => `<div><strong>${esc(k)}:</strong></div><div>${esc(v)}</div>`)
          .join("");

        appHtml = `
          <div class="gap-box">
            <div class="pipeline-strip">
              <span class="badge badge-green">✓ Personal AI Checked</span>
              <span class="badge badge-green">✓ Hospital AI Auto-Filled</span>
              ${statusChip}
            </div>
            <strong>Smallest Remaining Gap</strong>
            ${evalRows}
            <details>
              <summary>Auto-Filled Hospital Form</summary>
              <div class="kv-grid">${formEntries}</div>
            </details>
          </div>`;
      }

      return `
        <div class="card">
          <div class="card-header" style="margin-bottom:2px;">
            <div>
              <h3>${esc(h.short_name)} <span class="tag-subtle">${esc(h.state)}</span></h3>
              <p>${esc(h.urgent_need)}</p>
            </div>
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              ${permBadge}
              ${reqBtn}
              <button class="${h.hasPermission ? "btn-primary" : "btn-ghost"}" onclick="applyToHospital('${esc(h.id)}')">
                ${h.application ? "Re-Check" : h.hasPermission ? "Fast-Track Apply" : "Apply"}
              </button>
            </div>
          </div>
          ${appHtml}
        </div>`;
    })
    .join("");

  const rightCol = `
    <div>
      <div style="margin-bottom:10px; display:flex; justify-content:space-between; align-items:center;">
        <h2>Hospitals to Apply</h2>
        <span class="tag-subtle">Verified hospital permission required</span>
      </div>
      ${hospCards}
    </div>
  `;

  root.innerHTML = `<div class="grid-2">${leftCol}${rightCol}</div>`;
}

async function applyToHospital(hospitalId) {
  try {
    await api(`/api/doctor/${state.selectedDoctorId}/apply`, {
      method: "POST",
      body: JSON.stringify({ hospitalId }),
    });
    showToast("Dual-AI checked vault & pre-filled hospital form!");
    await render();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function requestPermission(hospitalId) {
  try {
    await api(`/api/doctor/${state.selectedDoctorId}/request-permission`, {
      method: "POST",
      body: JSON.stringify({ hospitalId }),
    });
    showToast("Access requested — switch to Hospital View to grant permission!");
    await render();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function quickUploadSample(kind) {
  const payload =
    kind === "referee"
      ? {
          docType: "referee",
          title: "Clinical Supervisor Referee Confirmation (<12m)",
          issuer: "Cairns Base Hospital ED",
          claimsSummary: "Recent rural clinical supervisor sign-off (<12 months)",
          pdfUrl: "/demo-credentials/sample_referee_confirmation.pdf",
        }
      : {
          docType: "qld_neoresus",
          title: "QCG Neonatal Resuscitation Certificate",
          issuer: "Queensland Health Clinical Excellence",
          claimsSummary: "QCG Neonatal Resuscitation Advanced Module",
          pdfUrl: "/demo-credentials/sample_qcg_neonatal_resus.pdf",
        };
  await api(`/api/doctor/${state.selectedDoctorId}/documents`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  showToast(`Added "${payload.title}" — gaps refreshed!`);
  await render();
}

function handleFileDrop(ev) {
  ev.preventDefault();
  ev.currentTarget.classList.remove("dragover");
  const file = ev.dataTransfer?.files?.[0];
  if (file) uploadRealFile(file);
}

function handleFileSelect(ev) {
  const file = ev.target?.files?.[0];
  if (file) uploadRealFile(file);
}

function uploadRealFile(file) {
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const dataUrl = String(reader.result || "");
      const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : "";
      const res = await api(`/api/doctor/${state.selectedDoctorId}/documents`, {
        method: "POST",
        body: JSON.stringify({ fileName: file.name, fileBase64: base64 }),
      });
      showToast(`Personal AI verified "${res.title}"!`);
      await render();
    } catch (err) {
      showToast(err.message, true);
    }
  };
  reader.readAsDataURL(file);
}

async function endPlacement() {
  await api(`/api/doctor/${state.selectedDoctorId}/end-placement`, { method: "POST" });
  const boot = await api("/api/bootstrap");
  state.doctors = boot.doctors;
  syncActorDropdown();
  showToast("Placement ended — all hospitals visible again");
  await render();
}

async function runProtocolSearch() {
  const inp = document.getElementById("protoSearchInput");
  if (inp) state.protocolQuery = inp.value;
  state.protocolSearchData = await api(`/api/doctor/${state.selectedDoctorId}/protocols/search`, {
    method: "POST",
    body: JSON.stringify({ query: state.protocolQuery }),
  });
  await render();
}

async function quickQuery(q) {
  state.protocolQuery = q;
  state.protocolSearchData = await api(`/api/doctor/${state.selectedDoctorId}/protocols/search`, {
    method: "POST",
    body: JSON.stringify({ query: q }),
  });
  await render();
}

async function clearSearch() {
  state.protocolQuery = "";
  state.protocolSearchData = null;
  await render();
}

// ---------------- HOSPITAL VIEW ----------------
function setHospitalTab(tab) {
  state.hospitalTab = tab;
  void renderHospital();
}

async function renderHospital() {
  const root = document.getElementById("appRoot");
  const data = await api(`/api/hospital/${state.selectedHospitalId}`);
  state.lastHospitalData = data;
  const h = data.hospital;

  const pendingApps = data.applications.filter((a) => a.status !== "approved").length;
  const availableDocs = data.doctorsDirectory.filter((d) => d.isAvailable);
  const placedDocs = data.doctorsDirectory.filter((d) => !d.isAvailable);

  const headerHtml = `
    <div class="card">
      <div class="card-header" style="margin-bottom:2px;">
        <div>
          <h2>${esc(h.short_name)} <span class="tag-subtle">${esc(h.state)}</span></h2>
          <p>Reviewer: <strong>${esc(h.reviewer_name)}</strong> · ${esc(h.reviewer_role)}</p>
        </div>
        <span class="badge badge-neutral">Need: ${esc(h.urgent_need)}</span>
      </div>
    </div>

    <div class="tabs">
      <button class="tab-btn ${state.hospitalTab === "doctors" ? "active" : ""}" onclick="setHospitalTab('doctors')">
        Available Doctors (${availableDocs.length})
      </button>
      <button class="tab-btn ${state.hospitalTab === "reviews" ? "active" : ""}" onclick="setHospitalTab('reviews')">
        15-Min Review Queue (${pendingApps})
      </button>
      <button class="tab-btn ${state.hospitalTab === "governance" ? "active" : ""}" onclick="setHospitalTab('governance')">
        Protocols & Change Impact (${data.changeEvents.length})
      </button>
    </div>
  `;

  let bodyHtml = "";

  // TAB 1: Available Doctors Pool
  if (state.hospitalTab === "doctors") {
    const availRows = availableDocs
      .map(
        (d) => `
        <div class="list-row">
          <div>
            <div style="display:flex; align-items:center; gap:7px;">
              <strong>${esc(d.name)}</strong>
              <span class="tag-subtle">${esc(d.ahpra_id)}</span>
              ${d.requestedAccessHere && !d.hasPermissionHere ? `<span class="badge badge-amber">Requested Access</span>` : ""}
            </div>
            <p>${esc(d.specialty)} · ${d.docCount} verified docs</p>
            <div class="pills">${d.expertise.map((t) => `<span class="badge badge-neutral">${esc(t)}</span>`).join("")}</div>
          </div>
          <div>
            ${
              d.hasPermissionHere
                ? `<span class="badge badge-green">✓ Permission Granted</span>`
                : `<button class="btn-primary" onclick="grantPermission('${esc(d.id)}')">Grant Permission</button>`
            }
          </div>
        </div>`
      )
      .join("");

    const placedRows = placedDocs
      .map(
        (d) => `
        <div class="list-row" style="opacity:0.6;">
          <div>
            <strong>${esc(d.name)}</strong>
            <p>${esc(d.specialty)}</p>
          </div>
          <span class="badge badge-neutral">Placed at ${esc(d.active_hospital_id)}</span>
        </div>`
      )
      .join("");

    bodyHtml = `
      <div class="card">
        <div class="card-header">
          <h3>Available Doctors</h3>
          <span class="tag-subtle">Grant permission so doctor can apply</span>
        </div>
        ${availRows || "<p>No unassigned doctors right now.</p>"}
      </div>
      ${placedRows ? `<div class="card"><h3>Currently Placed Elsewhere</h3>${placedRows}</div>` : ""}
    `;
  }

  // TAB 2: 15-Min AI Review Queue
  if (state.hospitalTab === "reviews") {
    const appCards = data.applications
      .map((a) => {
        const isApproved = a.status === "approved";
        const evalRows = a.evaluations
          .map((ev) => {
            const cls = ev.status === "SATISFIED" ? "badge-green" : ev.status === "EQUIVALENCE" ? "badge-amber" : "badge-red";
            const pdfBtn = ev.doc_pdf_url
              ? `<button class="btn-ghost" onclick="openPdf('${esc(ev.doc_pdf_url)}', '${esc(ev.doc_title || ev.req_code)}')">View Doc</button>`
              : "";
            const actions =
              !isApproved && ev.status === "EQUIVALENCE"
                ? `<div style="display:flex; gap:6px; margin-top:5px;">
                     <button class="btn-secondary" onclick="decideEquiv('${esc(ev.id)}', 'APPROVED_EQUIVALENT')">Accept Equivalent</button>
                     <button class="btn-ghost" onclick="decideEquiv('${esc(ev.id)}', 'REJECTED')">Reject</button>
                   </div>`
                : "";
            return `
              <div class="gap-row">
                <div>
                  <strong>${esc(ev.req_code)}:</strong> ${esc(ev.message)}
                  ${actions}
                </div>
                <div style="display:flex; gap:6px; align-items:center;">
                  ${pdfBtn}
                  <span class="badge ${cls}">${esc(ev.status)} · ${Math.round(ev.probability * 100)}%</span>
                </div>
              </div>`;
          })
          .join("");

        const formSummary = Object.entries(a.autofill)
          .map(([k, v]) => `<div><strong>${esc(k)}:</strong></div><div>${esc(v)}</div>`)
          .join("");

        return `
          <div class="card">
            <div class="card-header">
              <div>
                <h3>${esc(a.doctor_name)} <span class="tag-subtle">${esc(a.ahpra_id)}</span></h3>
                <p>Scope: ${esc(a.doctor_expertise.join(", "))}</p>
              </div>
              ${
                isApproved
                  ? `<span class="badge badge-green">✓ Approved & PDFs Provisioned</span>`
                  : `<span class="badge badge-amber">${esc(a.status)}</span>`
              }
            </div>

            ${evalRows ? `<div class="gap-box">${evalRows}</div>` : ""}

            <details>
              <summary>Pre-Filled Hospital Form</summary>
              <div class="kv-grid">${formSummary}</div>
            </details>

            ${
              !isApproved
                ? `<div style="margin-top:12px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
                    <label style="font-size:12px; color:var(--muted);">
                      <input type="checkbox" id="waiver_${esc(a.id)}" />
                      Urgent Rural Executive Waiver
                    </label>
                    <button class="btn-primary" onclick="approveApplication('${esc(a.id)}')">
                      Human Sign-Off: Approve & Send PDFs
                    </button>
                  </div>`
                : `<p style="margin-top:8px; font-size:12px;">Signed off by ${esc(a.approved_by)}</p>`
            }
          </div>`;
      })
      .join("");

    bodyHtml =
      appCards || `<div class="card"><p>No applications in queue yet. Switch to Doctor View and click Fast-Track Apply.</p></div>`;
  }

  // TAB 3: Protocols & Consequences of a Change
  if (state.hospitalTab === "governance") {
    const reqRows = data.requirements
      .map(
        (r) => `
        <div class="list-row">
          <div>
            <strong>${esc(r.code)}: ${esc(r.title)}</strong> <span class="tag-subtle">v${r.version}</span>
            <p>${esc(r.rule_text)}</p>
          </div>
          <button class="btn-secondary" onclick="openEditModal('requirement', '${esc(r.id)}')">Change Rule</button>
        </div>`
      )
      .join("");

    const protoRows = data.protocols
      .map(
        (p) => `
        <div class="list-row">
          <div>
            <strong>${esc(p.title)}</strong> <span class="tag-subtle">${esc(p.version)} · ${p.page_count}p</span>
            <p>${esc(p.key_excerpt)}</p>
          </div>
          <div style="display:flex; gap:6px;">
            <button class="btn-ghost" onclick="openPdf('${esc(p.pdf_url)}', '${esc(p.title)}')">PDF</button>
            <button class="btn-secondary" onclick="openEditModal('protocol', '${esc(p.id)}')">Update Protocol</button>
          </div>
        </div>`
      )
      .join("");

    const changeCards = data.changeEvents
      .map(
        (ce) => `
        <div class="gap-box" style="margin-bottom:10px;">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <strong>${esc(ce.entity_title)}</strong>
            <span class="badge badge-amber">${esc(ce.materiality)} · ${Math.round(ce.score * 100)}%</span>
          </div>
          <p>${esc(ce.diff_summary)}</p>
          <div style="margin-top:6px;">
            ${ce.impacts
              .map(
                (imp) => `
                <div class="gap-row">
                  <div><strong>[${esc(imp.target_type)}]</strong> ${esc(imp.target_label)} — ${esc(imp.action_needed)}</div>
                  <span class="badge badge-neutral">Review Queued</span>
                </div>`
              )
              .join("")}
          </div>
        </div>`
      )
      .join("");

    bodyHtml = `
      ${
        changeCards
          ? `<div class="card"><h3>Consequences of Recent Changes (Privileges Preserved)</h3>${changeCards}</div>`
          : ""
      }
      <div class="card">
        <div class="card-header">
          <h3>Hospital Requirements</h3>
          <span class="tag-subtle">Traces affected apps, docs & doctors</span>
        </div>
        ${reqRows}
      </div>
      <div class="card">
        <div class="card-header">
          <h3>Official Protocol PDFs (${data.protocols.length})</h3>
        </div>
        ${protoRows}
      </div>
    `;
  }

  root.innerHTML = headerHtml + bodyHtml;
}

async function grantPermission(doctorId) {
  await api(`/api/hospital/${state.selectedHospitalId}/grant-permission`, {
    method: "POST",
    body: JSON.stringify({ doctorId }),
  });
  showToast("Permission granted — doctor can now apply!");
  await renderHospital();
}

async function decideEquiv(evalId, decision) {
  await api(`/api/hospital/${state.selectedHospitalId}/evaluations/${evalId}/decide`, {
    method: "POST",
    body: JSON.stringify({ decision }),
  });
  showToast(decision === "APPROVED_EQUIVALENT" ? "Marked equivalent by reviewer" : "Marked missing");
  await renderHospital();
}

async function approveApplication(appId) {
  try {
    const waiverEl = document.getElementById(`waiver_${appId}`);
    const res = await api(`/api/hospital/${state.selectedHospitalId}/applications/${appId}/approve`, {
      method: "POST",
      body: JSON.stringify({ allowProvisionalWaiver: Boolean(waiverEl?.checked) }),
    });
    const boot = await api("/api/bootstrap");
    state.doctors = boot.doctors;
    showToast(`Approved! ${res.provisionedCount} PDFs provisioned & single-hospital isolation active.`);
    await renderHospital();
  } catch (err) {
    showToast(err.message, true);
  }
}

// Clean Modal for Requirement & Protocol Updates
function openEditModal(entityType, entityId) {
  let title = "";
  let currentText = "";
  let presets = [];

  if (entityType === "requirement") {
    const r = state.lastHospitalData?.requirements?.find((x) => x.id === entityId);
    if (!r) return;
    title = `Update ${r.code}: ${r.title}`;
    currentText = r.rule_text;
    presets = [
      ["+ Require 12m ALS2 & Airway", `${r.rule_text} Mandatory ALS2 & rural airway recertification every 12 months.`],
      ["+ Require Rural Simulation Log", `${r.rule_text} Must include documented rural simulation logbook.`],
    ];
  } else {
    const p = state.lastHospitalData?.protocols?.find((x) => x.id === entityId);
    if (!p) return;
    title = `Update Protocol: ${p.title}`;
    currentText = p.key_excerpt;
    presets = [
      ["+ 30-Min Antibiotic Escalation", `${p.key_excerpt} Updated escalation: administer first-line IV antibiotic within 30 minutes and call retrieval.`],
      ["+ Senior DMS Telehealth Check", `${p.key_excerpt} Mandatory senior telehealth review prior to vasopressor titration.`],
    ];
  }

  state.editContext = { entityType, entityId };
  document.getElementById("editModalTitle").textContent = title;
  document.getElementById("editModalSub").textContent = "Select a quick preset or edit wording below:";
  document.getElementById("editTextarea").value = currentText;
  document.getElementById("editPresets").innerHTML = presets
    .map(
      ([lbl], idx) =>
        `<button class="btn-secondary" type="button" onclick="applyEditPreset(${idx})">${esc(lbl)}</button>`
    )
    .join("");
  state.editContext.presets = presets;
  document.getElementById("editModal").classList.remove("hidden");
}

function applyEditPreset(idx) {
  const preset = state.editContext?.presets?.[idx];
  if (preset) document.getElementById("editTextarea").value = preset[1];
}

function closeEditModal() {
  document.getElementById("editModal").classList.add("hidden");
  state.editContext = null;
}

async function submitEditModal() {
  if (!state.editContext) return;
  const newText = document.getElementById("editTextarea").value.trim();
  if (!newText) return;
  const { entityType, entityId } = state.editContext;
  closeEditModal();
  const res = await api(`/api/hospital/${state.selectedHospitalId}/change`, {
    method: "POST",
    body: JSON.stringify({ entityType, entityId, newText }),
  });
  showToast(`Traced ${res.impactsCount} downstream consequences (${res.materiality})`);
  await renderHospital();
}

void init();
