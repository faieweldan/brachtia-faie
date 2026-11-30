import { expect, test } from "bun:test";

import { cancelEvent } from "@/lib/tenancy-events.server";
import { fakeDb, type Row } from "./fake-db";

/**
 * Cancelling a change cancels the schedules it made and keeps the originals
 * (30 Nov 2026). A migrated agreement has no schedule of ours, so the first
 * one a change makes is version 1 - it stayed "Generated".
 */
const R = "11111111-1111-4111-8111-111111111111";

async function cancelled(documents: Row[]) {
  const tables: Record<string, Row[]> = {
    agreement_documents: documents.map((d) => ({ agreement_id: "ag", status: "generated", ...d })),
  };
  const files = {
    [`tenancy-change/${R}/events.json`]: [
      {
        eventId: "e1", requestId: "r1", name: "Extension", date: "2026-12-01", tenancyId: "t1", agreementId: "ag",
        at: "2026-11-30T07:49:30.000Z", settledAt: "2026-11-30T07:49:40.000Z", docsMade: true, ipTotal: 0,
        flags: { room: false, unit: false, occupancy: false, date: "extension" },
        plan: { newAgreement: false, scheduleA: true, scheduleC: false, accessCard: false },
      },
    ],
  };
  await cancelEvent(fakeDb(tables, files).sb, R, "e1", "test", "Staff");
  return tables.agreement_documents!.filter((d) => d.status === "cancelled").map((d) => d.id);
}
const made = "2026-11-30T07:49:39.000Z";
// minutes before the change was confirmed
const before = "2026-11-30T07:48:33.000Z";

test("migrated: the extension's Schedule A is cancelled at version 1, the signed TA stays", async () => {
  expect(
    await cancelled([
      { id: "ta", doc_type: "agreement", version: 1, status: "signed", created_at: before },
      { id: "a1", doc_type: "sched_a", version: 1, created_at: made },
    ]),
  ).toEqual(["a1"]);
});

test("the original Schedule A stays, even made minutes before; only the extension's is cancelled", async () => {
  expect(
    await cancelled([
      { id: "a1", doc_type: "sched_a", version: 1, created_at: before },
      { id: "a2", doc_type: "sched_a", version: 2, created_at: made },
    ]),
  ).toEqual(["a2"]);
});
