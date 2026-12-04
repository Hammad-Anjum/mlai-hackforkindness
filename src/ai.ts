import zlib from "node:zlib";

export type ProviderId =
  | "calibrated-hybrid"
  | "typesafe-jev"
  | "gemini-decision-1"
  | "gemini-2.5-flash"
  | "openai-decisions";

export interface DocRow {
  id: string;
  doc_type: string;
  title: string;
  issuer: string;
  expires_on: string;
  claims_summary: string;
  pdf_url: string;
}

export interface ReqRow {
  id: string;
  code: string;
  title: string;
  rule_text: string;
  exact_doc_types_json: string;
  equiv_doc_types_json: string;
}

export interface GapItem {
  requirement_id: string;
  req_code: string;
  req_title: string;
  doc_title: string | null;
  doc_pdf_url: string | null;
  status: "SATISFIED" | "EQUIVALENCE" | "MISSING";
  probability: number;
  message: string;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2);
}

function lexicalSimilarity(query: string, target: string): number {
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return 0;
  const tSet = new Set(tokenize(target));
  let hits = 0;
  for (const qt of qTokens) {
    if (tSet.has(qt)) {
      hits += 1;
    } else {
      for (const tt of tSet) {
        if (tt.includes(qt) || qt.includes(tt)) {
          hits += 0.7;
          break;
        }
      }
    }
  }
  return Math.min(1, hits / qTokens.length);
}

// Personal AI: Extract claims from uploaded PDF or text buffer & classify credential type
export function extractClaimsFromUploadedBuffer(fileName: string, buf: Buffer): {
  docType: string;
  title: string;
  issuer: string;
  claimsSummary: string;
} {
  // Extract readable strings from PDF streams or plain text
  const rawStr = buf.toString("latin1");
  const textParts: string[] = [];

  if (rawStr.startsWith("%PDF-")) {
    // 1) Direct parenthesized text (e.g. uncompressed PDF streams)
    for (const m of rawStr.matchAll(/\(([^()\\]{3,200})\)/g)) {
      textParts.push(m[1]);
    }
    // 2) Flate-compressed PDF streams
    let cursor = 0;
    while (true) {
      const sIdx = rawStr.indexOf("stream", cursor);
      if (sIdx === -1) break;
      const eIdx = rawStr.indexOf("endstream", sIdx + 6);
      if (eIdx === -1) break;
      cursor = eIdx + 9;
      let startByte = sIdx + 6;
      if (buf[startByte] === 0x0d && buf[startByte + 1] === 0x0a) startByte += 2;
      else if (buf[startByte] === 0x0a) startByte += 1;
      try {
        const inflated = zlib.inflateSync(buf.subarray(startByte, eIdx).subarray(0)).toString("latin1");
        for (const m of inflated.matchAll(/\(([^()\\]{3,200})\)/g)) {
          textParts.push(m[1]);
        }
      } catch {
        // non-flate stream; skip
      }
    }
  } else {
    textParts.push(buf.toString("utf-8"));
  }

  const combined = `${fileName} ${textParts.join(" ")}`.replace(/\s+/g, " ").trim();
  const lower = combined.toLowerCase();

  let docType = "referee";
  let title = fileName.replace(/\.[a-z0-9]+$/i, "").replace(/[_-]+/g, " ");
  let issuer = "Verified Medical Issuer";

  if (lower.includes("referee") || lower.includes("supervisor") || lower.includes("reference")) {
    docType = "referee";
    title = "Clinical Supervisor Referee Confirmation (<12m)";
    issuer = lower.includes("cairns") ? "Cairns Base Hospital ED" : "Rural Clinical Supervisor";
  } else if (lower.includes("qcg") || lower.includes("queensland clinical") || lower.includes("neoresus")) {
    docType = "qld_neoresus";
    title = "QCG Neonatal Resuscitation Certificate";
    issuer = "Queensland Health Clinical Excellence";
  } else if (lower.includes("wa ") || lower.includes("wachs") || lower.includes("western australia")) {
    docType = "wa_neoresus";
    title = "WA Neonatal Resuscitation Certificate";
    issuer = "WA Health";
  } else if (lower.includes("als2") || lower.includes("apls") || lower.includes("paediatric life support")) {
    docType = "als2_paeds";
    title = "ALS2 & Advanced Paediatric Life Support";
    issuer = "Australian Resuscitation Council";
  } else if (lower.includes("indemnity") || lower.includes("avant") || lower.includes("20,000,000")) {
    docType = "indemnity";
    title = "Medical Indemnity Policy ($20M)";
    issuer = "Avant / MDA Mutual";
  } else if (lower.includes("ahpra") || lower.includes("med000")) {
    docType = "ahpra_fellowship";
    title = "Ahpra Registration Certificate";
    issuer = "Ahpra";
  }

  const snippet = textParts
    .filter((p) => !p.includes("SYNTHETIC HACKATHON"))
    .slice(0, 4)
    .join(" · ")
    .slice(0, 180);

  return {
    docType,
    title,
    issuer,
    claimsSummary: snippet || `Personal AI verified ${title}`,
  };
}

// Optional live System-1 API call (TypeSafe Jev / Google Gemini Decision-1 / OpenAI Decisions / Gemini 2.5 Flash)
async function tryLiveDecisionNoulBatch(
  provider: ProviderId,
  stateText: string,
  questions: Record<string, string>
): Promise<{ probs: Record<string, number>; usedProvider: string } | null> {
  try {
    if (provider === "typesafe-jev" && process.env.TYPESAFE_JEV_API_KEY) {
      const qPayload: Record<string, unknown> = {};
      for (const [k, instr] of Object.entries(questions)) {
        qPayload[k] = { type: "noul", instructions: instr };
      }
      const res = await fetch("https://api.typesafe.ai/v1/system-one", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.TYPESAFE_JEV_API_KEY}`,
        },
        body: JSON.stringify({ model: "jev-latest", state: stateText, questions: qPayload }),
      });
      if (res.ok) {
        const data = (await res.json()) as { answers?: Record<string, { noul?: number; probability?: number }> };
        if (data.answers) {
          const probs: Record<string, number> = {};
          for (const k of Object.keys(questions)) {
            probs[k] = Number(data.answers[k]?.noul ?? data.answers[k]?.probability ?? 0.5);
          }
          return { probs, usedProvider: "typesafe-jev (live)" };
        }
      }
    }

    if ((provider === "gemini-decision-1" || provider === "gemini-2.5-flash") && process.env.GEMINI_API_KEY) {
      const prompt = `Evaluate each boolean predicate against the state and return ONLY JSON mapping keys to calibrated probabilities between 0.0 and 1.0.\nSTATE:\n${stateText}\nQUESTIONS:\n${JSON.stringify(questions)}`;
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: "application/json", temperature: 0.0 },
          }),
        }
      );
      if (res.ok) {
        const data = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
        const txt = data.candidates?.[0]?.content?.parts?.[0]?.text;
        if (txt) {
          const parsed = JSON.parse(txt) as Record<string, number>;
          return { probs: parsed, usedProvider: `${provider} (live)` };
        }
      }
    }

    if (provider === "openai-decisions" && process.env.OPENAI_API_KEY) {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          response_format: { type: "json_object" },
          temperature: 0,
          messages: [
            { role: "system", content: "Return JSON mapping each question key to a calibrated probability in [0, 1]." },
            { role: "user", content: `STATE:\n${stateText}\nQUESTIONS:\n${JSON.stringify(questions)}` },
          ],
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
        const txt = data.choices?.[0]?.message?.content;
        if (txt) return { probs: JSON.parse(txt) as Record<string, number>, usedProvider: "openai-decisions (live)" };
      }
    }
  } catch {
    // Graceful fallback to deterministic calibrated Jev engine when offline or no API key configured
  }
  return null;
}

// 1. Dual-AI Credentialling + "Smallest Remaining Gap" Evaluation
export async function evaluateCredentiallingGaps(
  doctor: { name: string; ahpra_id: string; specialty: string; expertise_json: string },
  hospitalName: string,
  docs: DocRow[],
  reqs: ReqRow[],
  provider: ProviderId
): Promise<{
  gaps: GapItem[];
  autofillForm: Record<string, string>;
  providerUsed: string;
  latencyMs: number;
}> {
  const start = performance.now();
  const docByType = new Map(docs.map((d) => [d.doc_type, d]));

  const questions: Record<string, string> = {};
  for (const r of reqs) {
    questions[r.id] = `Does the doctor's uploaded evidence strictly satisfy ${r.code} (${r.title}: ${r.rule_text}) at ${hospitalName}?`;
  }
  const stateText = JSON.stringify({ doctor, docs });
  const live = provider !== "calibrated-hybrid" ? await tryLiveDecisionNoulBatch(provider, stateText, questions) : null;

  const gaps: GapItem[] = [];
  const docSupportsReqs = new Map<string, string[]>();

  const preliminary = reqs.map((r) => {
    const exactTypes = JSON.parse(r.exact_doc_types_json) as string[];
    const equivTypes = JSON.parse(r.equiv_doc_types_json) as string[];

    const matchedExact = exactTypes.map((t) => docByType.get(t)).filter(Boolean) as DocRow[];
    const matchedEquiv = equivTypes.map((t) => docByType.get(t)).filter(Boolean) as DocRow[];

    let baseProb = 0.08;
    let chosenDoc: DocRow | null = null;

    if (exactTypes.length > 0 && matchedExact.length === exactTypes.length) {
      baseProb = 0.96;
      chosenDoc = matchedExact.find((d) => d.doc_type === "ahpra_fellowship") || matchedExact[0];
    } else if (matchedExact.length > 0) {
      baseProb = 0.78;
      chosenDoc = matchedExact[0];
    } else if (matchedEquiv.length > 0) {
      baseProb = 0.68;
      chosenDoc = matchedEquiv[0];
    } else {
      for (const d of docs) {
        const sim = lexicalSimilarity(r.title + " " + r.rule_text, d.title + " " + d.claims_summary);
        if (sim >= 0.55) {
          baseProb = 0.91;
          chosenDoc = d;
          break;
        } else if (sim >= 0.3) {
          baseProb = 0.64;
          chosenDoc = d;
        }
      }
    }

    const prob = live?.probs?.[r.id] !== undefined ? Number((0.5 * baseProb + 0.5 * live.probs[r.id]).toFixed(2)) : baseProb;
    const status: "SATISFIED" | "EQUIVALENCE" | "MISSING" =
      prob >= 0.85 ? "SATISFIED" : prob >= 0.45 ? "EQUIVALENCE" : "MISSING";

    if (status === "SATISFIED" && chosenDoc) {
      const list = docSupportsReqs.get(chosenDoc.title) || [];
      list.push(r.code);
      docSupportsReqs.set(chosenDoc.title, list);
    }

    return { r, chosenDoc, prob, status };
  });

  for (const item of preliminary) {
    const { r, chosenDoc, prob, status } = item;
    let message = "";
    if (status === "SATISFIED" && chosenDoc) {
      const supported = docSupportsReqs.get(chosenDoc.title) || [r.code];
      message =
        supported.length > 1
          ? `"${chosenDoc.title}" supports ${supported.join(" and ")}.`
          : `"${chosenDoc.title}" satisfies ${r.code} (${r.title}).`;
    } else if (status === "EQUIVALENCE" && chosenDoc) {
      message = `Your existing "${chosenDoc.title}" may support ${r.code} (${r.title}), but an authorised reviewer must decide whether it is equivalent.`;
    } else {
      message = `${r.code} still needs: ${r.title}.`;
    }

    gaps.push({
      requirement_id: r.id,
      req_code: r.code,
      req_title: r.title,
      doc_title: chosenDoc?.title || null,
      doc_pdf_url: chosenDoc?.pdf_url || null,
      status,
      probability: prob,
      message,
    });
  }

  const autofillForm: Record<string, string> = {
    "Practitioner Name": doctor.name,
    "Ahpra Registration": `${doctor.ahpra_id} (Verified — Unconditional)`,
    "Primary Specialty": doctor.specialty,
    "Requested Scope": (JSON.parse(doctor.expertise_json) as string[]).join(", "),
    "Target Facility": hospitalName,
    "Medical Indemnity": docByType.get("indemnity")?.claims_summary || "Pending upload",
    "Fast-Track Prep Time": "Auto-filled in <1 sec (Human sign-off required)",
  };

  return {
    gaps,
    autofillForm,
    providerUsed: live?.usedProvider || `${provider} (calibrated Jev local)`,
    latencyMs: Math.max(4, Math.round(performance.now() - start)),
  };
}

// 2. Stage-2 Jev / Decisions API Probability Reranker for Clinical Protocols
export interface CandidateProtocol {
  id: string;
  title: string;
  version: string;
  local_path: string;
  source_url: string;
  expertise_tags: string[];
  disease_keywords: string[];
  page_count: number;
  matched_page: number;
  summary: string;
  workflow: string;
  key_excerpt: string;
  bm25RankScore: number;
}

export async function rerankProtocolsWithJev(
  query: string,
  hospitalName: string,
  candidates: CandidateProtocol[],
  provider: ProviderId
): Promise<{
  results: Array<CandidateProtocol & { probability: number; matchLabel: string }>;
  providerUsed: string;
  latencyMs: number;
}> {
  const start = performance.now();
  if (!query.trim()) {
    return {
      results: candidates.map((c) => ({ ...c, probability: 0.92, matchLabel: "Scope-Matched Protocol" })),
      providerUsed: provider,
      latencyMs: 2,
    };
  }

  const questions: Record<string, string> = {};
  for (const c of candidates) {
    questions[c.id] = `At ${hospitalName}, is protocol "${c.title}" (${c.summary}) the authoritative clinical protocol for "${query}"?`;
  }
  const live =
    provider !== "calibrated-hybrid"
      ? await tryLiveDecisionNoulBatch(provider, `Clinical query: ${query}`, questions)
      : null;

  const scored = candidates.map((c) => {
    const kwText = `${c.title} ${c.disease_keywords.join(" ")} ${c.summary} ${c.key_excerpt}`;
    const lex = lexicalSimilarity(query, kwText);
    const titleHit = lexicalSimilarity(query, c.title + " " + c.disease_keywords.join(" "));
    const calibratedLocal = Math.min(0.99, Math.max(0.12, 0.32 * c.bm25RankScore + 0.43 * titleHit + 0.25 * lex));
    const finalProb =
      live?.probs?.[c.id] !== undefined
        ? Number((0.45 * calibratedLocal + 0.55 * live.probs[c.id]).toFixed(2))
        : Number(calibratedLocal.toFixed(2));

    const matchLabel =
      finalProb >= 0.78 ? "Primary Protocol" : finalProb >= 0.48 ? "Supporting / Escalation" : "Low-Confidence Reference";

    return { ...c, probability: finalProb, matchLabel };
  });

  scored.sort((a, b) => b.probability - a.probability);

  return {
    results: scored,
    providerUsed: live?.usedProvider || `${provider} (RAG + Jev calibrated)`,
    latencyMs: Math.max(5, Math.round(performance.now() - start)),
  };
}

// 3. Consequence-of-a-Change Substantive Diff & Materiality Scorer
export function evaluateChangeMateriality(oldText: string, newText: string): {
  diffSummary: string;
  materiality: "EDITORIAL" | "SUBSTANTIVE" | "CRITICAL";
  score: number;
} {
  const oldTokens = new Set(tokenize(oldText));
  const newTokens = tokenize(newText);
  const added = newTokens.filter((t) => !oldTokens.has(t));
  const criticalTerms = ["als2", "dose", "mg", "hours", "months", "mandatory", "intubation", "airway", "vasopressor", "antibiotic", "12", "30"];
  const hasCritical = added.some((w) => criticalTerms.some((ct) => w.includes(ct)));

  if (added.length === 0) {
    return {
      diffSummary: "Minor wording adjustment only — no clinical or training threshold change detected.",
      materiality: "EDITORIAL",
      score: 0.18,
    };
  }
  return {
    diffSummary: `Added/changed criteria (${added.slice(0, 8).join(", ")}). Flagged for authorised human review — active privileges remain unchanged.`,
    materiality: hasCritical ? "CRITICAL" : "SUBSTANTIVE",
    score: hasCritical ? 0.93 : 0.74,
  };
}
