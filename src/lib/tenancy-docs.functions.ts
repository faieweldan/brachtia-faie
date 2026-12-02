import { createServerFn } from "@tanstack/react-start";

import type {
  AccessCardForm,
  AgreementDoc,
  AgreementDocType,
  TenancyAgreement,
} from "@/lib/tenancy-docs";
import { scheduleTypes, type DocumentPlan } from "@/lib/tenancy-change";

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Tenancy documents.
 *
 * Same shape as residents.functions.ts: snake_case in Postgres, camelCase in
 * TypeScript, translated here and nowhere else. The admin portal is behind the
 * staff passcode, so these use the privileged client like the other admin
 * functions do.
 */

/** the service-role client - only after the admin session is checked (adminDb) */
async function admin(): Promise<any> {
  const { adminDb } = await import("@/lib/admin-session.server");
  return adminDb();
}

const str = (v: unknown) => (v == null ? "" : String(v));

/** tenancies made on the Homes screen use short local ids, not database ids; only keep real ones */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const tenancyRef = (v?: string) => (v && UUID.test(v) ? v : null);

const TEMPLATE_KEY: Record<string, string> = {
  agreement: "tenancy_agreement",
  sched_a: "schedule_a",
  sched_b: "schedule_b",
  sched_c: "schedule_c",
  access_card: "access_card_form",
};

/** The Active template version of each document, for this resident's residence. */
export const templateVersionsFor = (db: any, residentId: string, residenceId?: string | null) => versions(db, residentId, residenceId);

async function versions(db: any, residentId: string, residenceId?: string | null): Promise<Record<string, string>> {
  const { activeVersions, residenceIdOf } = await import("@/lib/template-versions.server");
  // a residence named by the caller wins: a move's documents are the new residence's (2 Dec 2026)
  const byKey = await activeVersions(db, residenceId || (await residenceIdOf(db, residentId)));
  // Settings names the templates differently from the document types
  const out: Record<string, string> = {};
  for (const [type, key] of Object.entries(TEMPLATE_KEY)) out[type] = byKey[key]?.id ?? "";
  return out;
}

/**
 * Every document about to be made has an Active template with a file. A
 * document made from nothing - Schedule C before its file was uploaded - is a
 * blank page in the resident's record (Dani, 30 Sep 2026).
 */
async function requireFiles(db: any, residentId: string, types: string[]) {
  const missing = await missingFiles(db, residentId, types);
  if (missing) throw new Error(missing);
}

/** requireFiles' check, said instead of thrown - "" when every file is there */
async function missingFiles(db: any, residentId: string, types: string[]) {
  const { activeVersions, residenceIdOf } = await import("@/lib/template-versions.server");
  const byKey = await activeVersions(db, await residenceIdOf(db, residentId));
  // Schedule C is a checklist the resident answers on their signing page - no file (1 Oct 2026)
  const missing = types
    .filter((t) => t !== "sched_c" && !byKey[TEMPLATE_KEY[t] ?? t]?.hasFile)
    .map((t) => DOC_LABEL[t] ?? t);
  return missing.length
    ? `No file uploaded yet for: ${missing.join(", ")}. Upload and activate it in Settings → Templates first.`
    : "";
}

const DOC_LABEL: Record<string, string> = {
  agreement: "General Terms",
  sched_a: "Schedule A",
  sched_b: "Schedule B",
  sched_c: "Schedule C",
  access_card: "Access Card Form",
};

/**
 * The pack documents still in use. A document whose templates are all
 * deactivated in Settings is no longer made - not on generating, not on
 * renewing (30 Sep 2026).
 */
async function retiredDocKeys(db: any): Promise<Set<string>> {
  const { data } = await db.from("document_templates").select("doc_key, deactivated_at");
  const rows = (data ?? []) as { doc_key: string; deactivated_at: string | null }[];
  // Schedule C is the resident's checklist, not a template: always in the pack (1 Oct 2026)
  const keys = new Set(rows.map((r) => r.doc_key).filter((k) => k && k !== "schedule_c"));
  return new Set([...keys].filter((k) => rows.filter((r) => r.doc_key === k).every((r) => r.deactivated_at)));
}
const DOC_KEY_OF: Record<AgreementDocType, string> = {
  agreement: "tenancy_agreement",
  sched_a: "schedule_a",
  sched_b: "schedule_b",
  sched_c: "schedule_c",
};
async function cardFormFor(db: any, residentId: string) {
  const { hasCardForm } = await import("@/lib/template-versions.server");
  return hasCardForm(db, residentId);
}
async function docTypesInUse(db: any): Promise<AgreementDocType[]> {
  const retired = await retiredDocKeys(db);
  return (["agreement", "sched_a", "sched_b", "sched_c"] as AgreementDocType[]).filter((t) => !retired.has(DOC_KEY_OF[t]));
}

function toDoc(row: any): AgreementDoc {
  return {
    id: row.id,
    agreementId: row.agreement_id,
    docType: row.doc_type,
    version: row.version ?? 1,
    status: str(row.status),
    effectiveDate: str(row.effective_date),
    periodStart: str(row.period_start),
    periodEnd: str(row.period_end),
    mergeValues: (row.merge_values ?? {}) as Record<string, string>,
    supersedes: row.supersedes ?? undefined,
    createdAt: row.created_at ?? "",
  };
}

function toAgreement(row: any, docs: AgreementDoc[]): TenancyAgreement {
  return {
    id: row.id,
    residentId: row.resident_id,
    tenancyId: row.tenancy_id ?? undefined,
    agreementNo: str(row.agreement_no),
    kind: str(row.kind),
    createdAt: row.created_at ?? "",
    documents: docs
      .filter((d) => d.agreementId === row.id)
      .sort((a, b) => a.docType.localeCompare(b.docType) || b.version - a.version),
  };
}

function toCard(row: any): AccessCardForm {
  return {
    id: row.id,
    residentId: row.resident_id,
    reason: str(row.reason),
    cardNo: str(row.card_no),
    status: str(row.status),
    formDate: str(row.form_date),
    createdAt: row.created_at ?? "",
  };
}

/**
 * What the documents in the signing link still have empty, by field name - the
 * link is not sent until there is none (Dani, 28 Oct 2026, hard block).
 */
export const getSigningGaps = createServerFn({ method: "GET" })
  .inputValidator((data: { residentId: string }) => data)
  .handler(async ({ data }) => {
    const db = await admin();
    const { documentsOf } = await import("@/lib/signing.functions");
    const { documentGaps } = await import("@/lib/templates.functions");
    const docs = (await documentsOf(db, data.residentId)).filter((d) => d.kind === "agreement" && !d.signed && !d.form);
    return [...new Set((await Promise.all(docs.map((d) => documentGaps(db, d.id)))).flat())];
  });

/** everything the Tenancy tab shows, in one round trip */
export const getTenancyDocs = createServerFn({ method: "GET" })
  .inputValidator((data: { residentId: string }) => data)
  .handler(async ({ data }) => {
    const db = await admin();
    const { data: agreements, error } = await db
      .from("tenancy_agreements")
      .select("*")
      .eq("resident_id", data.residentId)
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);

    const ids = (agreements ?? []).map((a: any) => a.id);
    let docs: AgreementDoc[] = [];
    if (ids.length) {
      const { data: rows, error: dErr } = await db
        .from("agreement_documents")
        .select("*")
        .in("agreement_id", ids)
        .order("created_at", { ascending: true });
      if (dErr) throw new Error(dErr.message);
      docs = (rows ?? []).map(toDoc);
      // Schedule C's status is its check's, kept beside it (1 Oct 2026)
      const { readInventory } = await import("@/lib/inventory.server");
      for (const d of docs) {
        if (d.docType !== "sched_c") continue;
        d.stage = ["signed", "pending_stamping", "stamped"].includes(d.status)
          ? "signed"
          : ((await readInventory(db, data.residentId, d.id, "in"))?.status ?? "open");
      }
    }

    const { data: cards, error: cErr } = await db
      .from("access_card_forms")
      .select("*")
      .eq("resident_id", data.residentId)
      .order("created_at", { ascending: false });
    if (cErr) throw new Error(cErr.message);

    return {
      agreements: (agreements ?? []).map((a: any) => toAgreement(a, docs)),
      accessCards: (cards ?? []).map(toCard),
    };
  });

/**
 * Generate the initial document pack: one Agreement No. shared by the four
 * agreement documents, plus the first Access Card Form. The reviewed merge
 * values are snapshotted onto every document.
 */
export const generateDocumentPack = createServerFn({ method: "POST" })
  .inputValidator(
    (data: {
      residentId: string;
      tenancyId?: string | undefined;
      mergeValues: Record<string, string>;
      periodStart?: string | undefined;
      periodEnd?: string | undefined;
      /** the resident's files to merge after the access card form - IC copy, photo */
      cardAttachments?: string[] | undefined;
      /** who made the pack - required, kept with every document (Dani, 6 Oct 2026) */
      preparedBy: string;
    }) => data,
  )
  .handler(async ({ data }) => {
    const db = await admin();
    const { requireSigner, requireStaff } = await import("@/lib/staff.server");
    await requireStaff(db, data.preparedBy, "Choose who is preparing this pack");
    // the one who prepares it signs it for Brachtia (Dani, 4 Nov 2026)
    await requireSigner(db, data.preparedBy);

    const { data: existing } = await db
      .from("tenancy_agreements")
      .select("id")
      .eq("resident_id", data.residentId)
      .limit(1);
    if (existing?.length) throw new Error("This resident already has a document pack");
    {
      const types: string[] = [...(await docTypesInUse(db))];
      // the card form only where the residence has one (hasCardForm, 28 Oct 2026)
      if (await cardFormFor(db, data.residentId)) types.push("access_card");
      await requireFiles(db, data.residentId, types);
    }

    // TA + Resident ID + their own sequence (agreement-no.ts, 12 Oct 2026)
    const { nextAgreementNo } = await import("@/lib/agreement-no");
    const agreementNo = await nextAgreementNo(db, data.residentId);

    const { data: agreement, error: aErr } = await db
      .from("tenancy_agreements")
      .insert({
        resident_id: data.residentId,
        tenancy_id: tenancyRef(data.tenancyId),
        agreement_no: agreementNo,
        kind: "initial",
      })
      .select()
      .single();
    if (aErr) throw new Error(aErr.message);

    const docTypes = await docTypesInUse(db);
    const today = new Date().toISOString().slice(0, 10);
    const tv = await versions(db, data.residentId);
    // the number this pack got, in every place its documents print it (agreementNoValues)
    const { agreementNoValues, signerValues } = await import("@/lib/templates.functions");
    const numbered = await agreementNoValues(db, data.residentId, docTypes.map((t) => tv[t] ?? ""));
    // and Prepared by's name, title and signature wherever the templates ask for the signatory's
    const signed = await signerValues(db, data.residentId, docTypes.map((t) => tv[t] ?? ""), data.preparedBy);
    const { error: dErr } = !docTypes.length ? { error: null } : await db.from("agreement_documents").insert(
      docTypes.map((t) => ({
        agreement_id: agreement.id,
        doc_type: t,
        version: 1,
        status: "generated",
        effective_date: today,
        period_start: data.periodStart || null,
        period_end: data.periodEnd || null,
        // who made it, and when - the audit trail, beside the values it was made from
        merge_values: { ...data.mergeValues, ...numbered, ...signed, prepared_by: data.preparedBy, prepared_at: new Date().toISOString() },
        template_version_id: tv[t] || null,
      })),
    );
    if (dErr) throw new Error(dErr.message);

    if (await cardFormFor(db, data.residentId)) {
      // Brachtia fills it and hands it to ARC - nothing for the resident to sign (Dani, 2 Oct 2026)
      const { data: card, error: cErr } = await db
        .from("access_card_forms")
        .insert({
          resident_id: data.residentId,
          reason: "Initial Tenancy",
          status: "pending_approval",
          template_version_id: tv["access_card"] || null,
        })
        .select("id")
        .single();
      if (cErr) throw new Error(cErr.message);
      const { ownFiles, writeCardExtras } = await import("@/lib/access-card.functions");
      await writeCardExtras(db, card.id, { attachments: ownFiles(data.residentId, data.cardAttachments ?? []) });
    }

    return { ok: true as const, agreementId: agreement.id, agreementNo };
  });

/**
 * Issue a revised schedule under the same Agreement No. The previous version
 * is kept and linked through `supersedes`.
 */
type ReviseInput = {
  agreementId: string;
  docType: AgreementDocType;
  mergeValues: Record<string, string>;
  periodStart?: string;
  periodEnd?: string;
  /** the residence whose templates it is made on - a move's new one; absent: the resident's */
  residenceId?: string | undefined;
};

export const reviseSchedule = createServerFn({ method: "POST" })
  .inputValidator((data: ReviseInput) => data)
  .handler(async ({ data }) => reviseScheduleWith(await admin(), data));

/** reviseSchedule's body - handed the client, so Update Tenancy's daily job (no admin session) can run it */
export async function reviseScheduleWith(db: any, data: ReviseInput) {
  {
    const { data: current, error } = await db
      .from("agreement_documents")
      .select("*")
      .eq("agreement_id", data.agreementId)
      .eq("doc_type", data.docType)
      .order("version", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    /*
     * A migrated agreement (Migration 1) holds only the old signed TA as one
     * file - there is no schedule of ours to revise. Its first extension or
     * room change makes version 1 of that schedule under the same Agreement
     * No., next to the old TA (Dani, 12 Oct 2026). Any other agreement without
     * the schedule is still refused.
     */
    let base: { id: string | null; version: number; period_start: string | null; period_end: string | null } | null = current;
    if (!base) {
      const { data: migrated } = await db
        .from("agreement_documents")
        .select("period_start, period_end, merge_values")
        .eq("agreement_id", data.agreementId)
        .eq("doc_type", "agreement")
        .limit(1)
        .maybeSingle();
      if (
        agreementSource(
          migrated ? [{ doc_type: "agreement", merge_values: migrated.merge_values }] : [],
        ) !== "migrated"
      )
        throw new Error("No existing schedule to revise");
      base = { id: null, version: 0, period_start: migrated?.period_start ?? null, period_end: migrated?.period_end ?? null };
    }

    const today = new Date().toISOString().slice(0, 10);
    const { data: ag } = await db.from("tenancy_agreements").select("resident_id").eq("id", data.agreementId).maybeSingle();
    const tv = await versions(db, ag?.resident_id ?? "", data.residenceId);
    const { error: iErr } = await db.from("agreement_documents").insert({
      agreement_id: data.agreementId,
      doc_type: data.docType,
      version: (base.version ?? 0) + 1,
      status: "generated",
      effective_date: today,
      period_start: data.periodStart || base.period_start,
      period_end: data.periodEnd || base.period_end,
      merge_values: data.mergeValues,
      supersedes: base.id,
      template_version_id: tv[data.docType] || null,
    });
    if (iErr) throw new Error(iErr.message);
    return { ok: true as const };
  }
}

/** a renewal is a brand-new Agreement No. with a fresh set of four documents */
type RenewInput = {
  residentId: string;
  /**
   * The agreement an Update Tenancy event already made, made again in place -
   * its row and Agreement No. kept, its unsigned documents replaced
   * (regenerateEventAgreement, 14 Oct 2026). Absent: a new agreement.
   */
  agreementId?: string | undefined;
  tenancyId?: string | undefined;
  mergeValues: Record<string, string>;
  periodStart?: string | undefined;
  periodEnd?: string | undefined;
};

export const renewAgreement = createServerFn({ method: "POST" })
  .inputValidator((data: RenewInput) => data)
  .handler(async ({ data }) => renewAgreementWith(await admin(), data));

/** renewAgreement's body - handed the client, so Update Tenancy's daily job (no admin session) can run it */
export async function renewAgreementWith(db: any, data: RenewInput) {
  {
    await requireFiles(db, data.residentId, [...(await docTypesInUse(db))]);
    let agreement: any;
    if (data.agreementId) {
      // made again: the same agreement and number; what it held goes, unless signed
      const { data: found } = await db.from("tenancy_agreements").select("*").eq("id", data.agreementId).maybeSingle();
      if (!found || found.resident_id !== data.residentId) throw new Error("This agreement no longer exists.");
      await clearPackDocuments(db, found);
      agreement = found;
    } else {
      // TA + Resident ID + their own sequence (agreement-no.ts, 12 Oct 2026)
      const { nextAgreementNo } = await import("@/lib/agreement-no");
      const { data: made, error: aErr } = await db
        .from("tenancy_agreements")
        .insert({
          resident_id: data.residentId,
          tenancy_id: tenancyRef(data.tenancyId),
          agreement_no: await nextAgreementNo(db, data.residentId),
          kind: "renewal",
        })
        .select()
        .single();
      if (aErr) throw new Error(aErr.message);
      agreement = made;
    }
    const agreementNo = String(agreement.agreement_no);
    // the number goes on its own documents - the values were built before it existed (10 Oct 2026)
    for (const k of Object.keys(data.mergeValues)) if (/^agreement_(id|no)$/i.test(k)) data.mergeValues[k] = agreementNo;

    const docTypes = await docTypesInUse(db);
    const today = new Date().toISOString().slice(0, 10);
    const tv = await versions(db, data.residentId);
    // the number this pack got, in every place its documents print it (agreementNoValues)
    const { agreementNoValues } = await import("@/lib/templates.functions");
    const numbered = await agreementNoValues(db, data.residentId, docTypes.map((t) => tv[t] ?? ""));
    const { error: dErr } = !docTypes.length ? { error: null } : await db.from("agreement_documents").insert(
      docTypes.map((t) => ({
        agreement_id: agreement.id,
        doc_type: t,
        version: 1,
        status: "generated",
        effective_date: today,
        period_start: data.periodStart || null,
        period_end: data.periodEnd || null,
        merge_values: { ...data.mergeValues, ...numbered },
        template_version_id: tv[t] || null,
      })),
    );
    if (dErr) throw new Error(dErr.message);
    return { ok: true as const, agreementId: agreement.id, agreementNo };
  }
}

/* ------------------------------------------------- Update Tenancy preflight */

/**
 * How an agreement came to be on file: made here from the templates, migrated
 * from the master list (the old signed TA as one file), or uploaded as the
 * scans of a paper agreement.
 */
export type AgreementSource = "generated" | "migrated" | "uploaded";

/** read from what the documents say about themselves - set by migration/import.server.ts and uploadExistingAgreement */
export function agreementSource(docs: { doc_type: string; merge_values?: any }[]): AgreementSource {
  if (docs.some((d) => d.doc_type === "agreement" && d.merge_values?.source === "migrated"))
    return "migrated";
  if (docs.some((d) => d.merge_values?.source === "uploaded")) return "uploaded";
  return "generated";
}

export type DocumentStep = {
  /** the event's date */
  date: string;
  document: string;
  /** a new agreement; a new version of a schedule; its first version (a migrated agreement); a new form */
  action: "new_agreement" | "revise" | "first_version" | "new_form";
  /** null: the agreement a renewal earlier in the request makes */
  agreementId: string | null;
  agreementNo: string;
  source: AgreementSource | "renewal";
  version?: number;
};

export type DocumentPreflight =
  | { ok: true; agreementId: string | null; steps: DocumentStep[] }
  | { ok: false; error: string; steps: DocumentStep[] };

type AgreementOnFile = {
  id: string;
  agreementNo: string;
  docs: { doc_type: string; version?: number | null; merge_values?: any }[];
};

/**
 * The documents an Update Tenancy request will make, event by event, checked
 * against the agreement on file with the rules that make them later
 * (renewAgreementWith, reviseScheduleWith, makeCardForm) - so a request whose
 * documents cannot be made is refused before anything is saved (14 Oct 2026).
 * Before, it was found out only once the IP was paid: the invoice, the credit,
 * the room held and the rent change were all made, and the documents never.
 *   - a renewal: a new agreement - every document in use needs its file
 *   - Schedule A / C: a new version of the one on the agreement; a migrated
 *     agreement has none, and gets version 1 next to the old TA (12 Oct 2026);
 *     any other agreement without it - a paper one uploaded without that
 *     schedule - cannot be revised
 *   - the access card form: always a new form
 * A later event starts from what the earlier one leaves - after a renewal, its
 * new agreement.
 */
export function planDocumentSteps(
  agreement: AgreementOnFile | null,
  events: { date: string; name?: string; plan: DocumentPlan }[],
  renewal: { docTypes: AgreementDocType[]; missingFiles: string },
): DocumentPreflight {
  const steps: DocumentStep[] = [];
  const fail = (why: string): DocumentPreflight => ({
    ok: false,
    error: `Update Tenancy cannot be confirmed: ${why} Nothing was saved.`,
    steps,
  });
  let current: {
    id: string | null;
    no: string;
    source: AgreementSource | "renewal";
    versions: Map<string, number>;
  } | null = agreement
    ? {
        id: agreement.id,
        no: agreement.agreementNo,
        source: agreementSource(agreement.docs),
        versions: new Map(
          agreement.docs.map((d) => [
            d.doc_type,
            Math.max(
              ...agreement.docs
                .filter((x) => x.doc_type === d.doc_type)
                .map((x) => Number(x.version ?? 1)),
            ),
          ]),
        ),
      }
    : null;

  for (const e of events) {
    const what = (e.name || "change").toLowerCase();
    if (e.plan.newAgreement) {
      if (renewal.missingFiles) return fail(renewal.missingFiles);
      steps.push({
        date: e.date,
        document: "New agreement",
        action: "new_agreement",
        agreementId: null,
        agreementNo: "",
        source: "renewal",
      });
      current = {
        id: null,
        no: "",
        source: "renewal",
        versions: new Map(renewal.docTypes.map((t) => [t, 1])),
      };
    }
    for (const t of scheduleTypes(e.plan)) {
      const label = DOC_LABEL[t]!;
      if (!current)
        return fail(
          `there is no tenancy agreement on record, so ${label} cannot be revised for the ${what}. Generate or upload the agreement on the Tenancy tab first.`,
        );
      const v = current.versions.get(t);
      const step = {
        date: e.date,
        document: label,
        agreementId: current.id,
        agreementNo: current.no,
        source: current.source,
      };
      if (v) {
        steps.push({ ...step, action: "revise", version: v + 1 });
        current.versions.set(t, v + 1);
      } else if (current.source === "migrated") {
        steps.push({ ...step, action: "first_version", version: 1 });
        current.versions.set(t, 1);
      } else if (current.source === "uploaded") {
        return fail(
          `agreement ${current.no} was uploaded as a signed paper agreement without its own ${label}, so there is no ${label} to revise for the ${what}.`,
        );
      } else if (current.source === "renewal") {
        return fail(
          `the new agreement the renewal makes will have no ${label} (its template is deactivated), so the ${what} after it cannot revise one.`,
        );
      } else {
        return fail(`agreement ${current.no} has no ${label} to revise for the ${what}.`);
      }
    }
    if (e.plan.accessCard)
      steps.push({
        date: e.date,
        document: DOC_LABEL["access_card"]!,
        action: "new_form",
        agreementId: null,
        agreementNo: "",
        source: current?.source ?? "generated",
      });
  }
  return { ok: true, agreementId: agreement?.id ?? null, steps };
}

/**
 * The preflight for Update Tenancy (applyTenancyChangeWith): reads the agreement
 * on file - the latest, the one a schedule revision goes on - and writes nothing.
 */
export async function updateTenancyDocumentPreflight(
  db: any,
  residentId: string,
  events: { date: string; name?: string; plan: DocumentPlan }[],
): Promise<DocumentPreflight> {
  const { data: ag, error } = await db
    .from("tenancy_agreements")
    .select("id, agreement_no")
    .eq("resident_id", residentId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const { data: docs, error: dErr } = ag
    ? await db
        .from("agreement_documents")
        .select("doc_type, version, merge_values")
        .eq("agreement_id", ag.id)
    : { data: [], error: null };
  if (dErr) throw new Error(dErr.message);
  const renewing = events.some((e) => e.plan.newAgreement);
  const docTypes = renewing ? await docTypesInUse(db) : [];
  return planDocumentSteps(
    ag
      ? { id: String(ag.id), agreementNo: str(ag.agreement_no), docs: (docs ?? []) as any[] }
      : null,
    events,
    { docTypes, missingFiles: renewing ? await missingFiles(db, residentId, docTypes) : "" },
  );
}

export const setDocumentStatus = createServerFn({ method: "POST" })
  .inputValidator((data: { documentId: string; status: string }) => data)
  .handler(async ({ data }) => {
    const db = await admin();
    const { error } = await db
      .from("agreement_documents")
      .update({ status: data.status })
      .eq("id", data.documentId);
    if (error) throw new Error(error.message);
    return { ok: true as const };
  });

export const createAccessCardForm = createServerFn({ method: "POST" })
  .inputValidator((data: { residentId: string; reason: string }) => data)
  .handler(async ({ data }) => {
    const db = await admin();
    const tv = await versions(db, data.residentId);
    const { error } = await db
      .from("access_card_forms")
      .insert({ resident_id: data.residentId, reason: data.reason, status: "generated", template_version_id: tv["access_card"] || null });
    if (error) throw new Error(error.message);
    return { ok: true as const };
  });

export const updateAccessCard = createServerFn({ method: "POST" })
  .inputValidator((data: { id: string; status?: string; cardNo?: string }) => data)
  .handler(async ({ data }) => {
    const db = await admin();
    const patch: Record<string, string> = {};
    if (data.status !== undefined) patch["status"] = data.status;
    if (data.cardNo !== undefined) patch["card_no"] = data.cardNo;
    const { error } = await db.from("access_card_forms").update(patch).eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true as const };
  });

/**
 * Open a generated document: the exact template version it was generated with,
 * plus the values snapshotted at generation. Later template changes never alter it.
 */
export const getDocumentView = createServerFn({ method: "GET" })
  .inputValidator((data: { kind: "agreement" | "card"; id: string }) => data)
  .handler(async ({ data }) => {
    const db = await admin();
    let versionId: string | null = null;
    let values: Record<string, string> = {};
    if (data.kind === "agreement") {
      const { data: doc, error } = await db.from("agreement_documents").select("template_version_id, merge_values").eq("id", data.id).single();
      if (error) throw new Error(error.message);
      versionId = doc.template_version_id;
      values = doc.merge_values ?? {};
    } else {
      const { data: card, error } = await db.from("access_card_forms").select("resident_id, template_version_id").eq("id", data.id).single();
      if (error) throw new Error(error.message);
      versionId = card.template_version_id;
      // access card forms share the pack's reviewed values
      const { data: ag } = await db.from("tenancy_agreements").select("id").eq("resident_id", card.resident_id).order("created_at", { ascending: false }).limit(1);
      if (ag?.length) {
        const { data: d } = await db.from("agreement_documents").select("merge_values").eq("agreement_id", ag[0].id).limit(1);
        values = d?.[0]?.merge_values ?? {};
      }
    }
    if (!versionId) return { html: null as string | null, version: null as number | null, values };
    const { data: tv, error: tErr } = await db.from("template_versions").select("content_html, version").eq("id", versionId).single();
    if (tErr) throw new Error(tErr.message);
    return { html: tv.content_html as string, version: tv.version as number, values };
  });

/**
 * Take back a pack that nothing has happened to yet (Dani, 30 Sep 2026): every
 * document still "generated" - none sent, signed or submitted. It is removed
 * as if never made, so it can be generated again from the current templates.
 * A sent link, or an inventory check sent in but not yet confirmed, does not
 * stop it (Dani, 1 Oct 2026); anything signed does - that is the record.
 */
/** What a document can be while its pack may still be reset: not signed. */
export const RESETTABLE = new Set(["generated", "pending_signature", "submitted"]);

/** A second agreement made again from the Update Tenancy change that made it - same number (regenerateEventAgreement) */
export const regenerateAgreement = createServerFn({ method: "POST" })
  .inputValidator((data: { agreementId: string }) => data)
  .handler(async ({ data }) => {
    const { regenerateEventAgreement } = await import("@/lib/tenancy-events.server");
    return regenerateEventAgreement(await admin(), data.agreementId);
  });

export const undoDocumentPack = createServerFn({ method: "POST" })
  .inputValidator((data: { agreementId: string }) => data)
  .handler(async ({ data }) => resetDocumentPack(await admin(), data.agreementId));

/**
 * A pack's documents taken away, the agreement kept - the reset and a second
 * agreement made again (renewAgreementWith) both do it. Refused once anything
 * is signed: that is a record. An inventory check sent in goes with its Schedule C.
 */
async function clearPackDocuments(db: any, agreement: { id: string; resident_id: string }) {
  const { data: docs } = await db.from("agreement_documents").select("id, doc_type, status").eq("agreement_id", agreement.id);
  if ((docs ?? []).some((d: any) => !RESETTABLE.has(d.status))) {
    throw new Error("A document in this pack is already signed, so it is a record and can no longer be made again.");
  }
  for (const d of (docs ?? []) as any[]) {
    if (d.doc_type !== "sched_c") continue;
    const files = ["in", "out"].flatMap((m) => ["json", "pdf"].map((x) => `inventory/${agreement.resident_id}/${d.id}-${m}.${x}`).concat(`inventory/${agreement.resident_id}/${d.id}-${m}-signature.png`));
    await db.storage.from("resident-documents").remove(files);
    const { removePhotos } = await import("@/lib/inventory.server");
    await removePhotos(db, agreement.resident_id, d.id);
  }
  const { error } = await db.from("agreement_documents").delete().eq("agreement_id", agreement.id);
  if (error) throw new Error(error.message);
}

/** The reset itself - also run by a room change before the tenancy starts. Throws when anything is signed. */
export async function resetDocumentPack(db: any, agreementId: string) {
    const data = { agreementId };
    const { data: agreement } = await db.from("tenancy_agreements").select("id, resident_id, kind").eq("id", data.agreementId).maybeSingle();
    if (!agreement) throw new Error("This pack no longer exists.");
    /*
     * What an Update Tenancy change made belongs to that change (Dani, 14 Oct
     * 2026): a second agreement, or a revised schedule on the first, stays as
     * long as the change does. Removing it here left the change going ahead
     * with no agreement, and nothing could make it again. It goes only when
     * the change is cancelled; until signed it can be made again in place.
     */
    if (agreement.kind !== "initial") {
      throw new Error("This agreement was made by an Update Tenancy change. Generate it again, or cancel the change to remove it.");
    }
    const { data: docs } = await db.from("agreement_documents").select("id, doc_type, status, version").eq("agreement_id", agreement.id);
    if ((docs ?? []).some((d: any) => Number(d.version ?? 1) > 1 && d.status !== "cancelled")) {
      throw new Error("A schedule in this pack was revised by an Update Tenancy change. Cancel that change before resetting the pack.");
    }
    if ((docs ?? []).some((d: any) => !RESETTABLE.has(d.status))) {
      throw new Error("A document in this pack is already signed, so it is a record and can no longer be reset.");
    }
    // the first pack brought the first access card form with it; it goes too
    let cardIds: string[] = [];
    if (agreement.kind === "initial") {
      const { data: cards } = await db.from("access_card_forms").select("id, status, card_no").eq("resident_id", agreement.resident_id);
      // not handed to ARC yet - no serial number given back - it can still be made again
      const untouchedCard = (c: any) => c.status === "generated" || (c.status === "pending_approval" && !c.card_no);
      if ((cards ?? []).some((c: any) => !untouchedCard(c))) {
        throw new Error("The access card form has moved on (signed or submitted), so this pack can no longer be reset.");
      }
      cardIds = (cards ?? []).map((c: any) => c.id);
    }
    await clearPackDocuments(db, agreement);
    if (cardIds.length) {
      const { error: cErr } = await db.from("access_card_forms").delete().in("id", cardIds);
      if (cErr) throw new Error(cErr.message);
    }
    const { error: aErr } = await db.from("tenancy_agreements").delete().eq("id", agreement.id);
    if (aErr) throw new Error(aErr.message);
    return { ok: true as const };
}
