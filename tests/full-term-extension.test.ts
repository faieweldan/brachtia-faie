import { describe, expect, test } from "bun:test";

import { buildPeriods, fullTermBalance, fullTermCredit, fullTermDue, type ScheduleTerms } from "@/lib/rental-schedule";
import { ensureRentSchedule, plannedRent, syncScheduledRent } from "@/lib/rent-schedule.server";
import { cancelEvent, processResident } from "@/lib/tenancy-events.server";
import { rentInForce } from "@/lib/tenancy-facts.server";
import { fakeDb, type Row } from "./fake-db";

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Full term extended or renewed (30 Nov 2026): a booking's rent stays on the
 * initial payment; the new term is one Rental invoice, for days not billed yet.
 * The example: RM950, 1 Oct - 30 Nov, extended to 28 Feb.
 */
const R = "11111111-1111-4111-8111-111111111111";
const T = "22222222-2222-4222-8222-222222222222";
const NEW = { start: "2026-12-01", end: "2027-02-28", rent: 950 };
const terms: ScheduleTerms = {
  monthlyRent: 950, frequency: "full", firstPeriodStart: NEW.start, firstPeriodEnd: NEW.end,
  firstDueDate: "2026-12-05", tenancyEnd: NEW.end, finalAmount: null,
};

function setup(o: { frequency?: string; advance?: number; notes?: string; bills?: Row[]; paySchedule?: string } = {}) {
  const tables: Record<string, Row[]> = {
    tenancies: [{ id: T, resident_id: R, enquiry_id: null, start_date: "2026-10-01", end_date: "2026-11-30" }],
    residents: [{ id: R, full_name: "Test Resident", pay_schedule: o.paySchedule ?? "full" }],
    invoices: [
      { id: "ip", resident_id: R, invoice_type: "initial", status: "paid", total: 1900, monthly_rent: 950,
        payment_frequency: o.frequency ?? "full", notes: o.notes ?? "", created_at: "2026-09-20" },
      ...(o.bills ?? []),
    ],
    invoice_items: [{ invoice_id: "ip", kind: "advance", amount: o.advance ?? 1900, quantity: 1 }],
    rental_schedules: [], payments: [], beds: [], placement_holds: [],
  };
  const files: Record<string, unknown> = {};
  return { tables, files, db: fakeDb(tables, files, { void_invoice_to_credit: () => ({ ok: true, cash: 100 }) }) };
}
const rent = (tables: Record<string, Row[]>) => tables.invoices!.filter((i) => i.invoice_type === "rental");

describe("the new term's bill", () => {
  test("a booking alone makes no rent terms, as before", async () => {
    const { db, tables } = setup();
    expect(await ensureRentSchedule(db.sb, T)).toBe(false);
    expect(tables.rental_schedules).toEqual([]);
  });

  test("extended: one Rental invoice, RM2,850, billed 17 Nov and due 5 Dec; running it again makes no second", async () => {
    const { db, tables } = setup();
    for (let i = 0; i < 2; i++) {
      expect(await ensureRentSchedule(db.sb, T, NEW)).toBe(true);
      await syncScheduledRent(db.sb, T);
    }
    expect(tables.rental_schedules).toHaveLength(1);
    expect(rent(tables)).toHaveLength(1);
    expect(rent(tables)[0]).toMatchObject({
      period_start: "2026-12-01", period_end: "2027-02-28", total: 2850,
      payment_frequency: "full", bill_on: "2026-11-17", payment_terms: "NET18",
    });
    const line = tables.invoice_items!.find((i) => i.invoice_id === rent(tables)[0]!.id)!;
    expect(line.kind).toBe("rent");
    expect(line.label).not.toContain("pro-rated");
  });

  test("the invoice's Full term wins over another schedule on the profile", async () => {
    const { db, tables } = setup({ paySchedule: "bimonthly" });
    await ensureRentSchedule(db.sb, T, NEW);
    expect(tables.rental_schedules![0]!.frequency).toBe("full");
  });

  test("the review shows the same bill and saves nothing", async () => {
    const { db } = setup();
    const p = await plannedRent(db.sb, T, { newTerm: NEW, tenancyEnd: NEW.end, monthlyRent: 950 });
    expect(p!.made.map((m) => [m.period.start, m.period.end, m.period.amount])).toEqual([["2026-12-01", "2027-02-28", 2850]]);
    expect(db.writes).toEqual([]);
  });

  test("a repeating schedule still bills each cycle", async () => {
    const { db, tables } = setup({ frequency: "monthly" });
    await ensureRentSchedule(db.sb, T, NEW);
    await syncScheduledRent(db.sb, T);
    expect(rent(tables).map((i) => i.total)).toEqual([950, 950, 950]);
  });
});

describe("only days not billed yet", () => {
  const bill = (end: string, status = "issued") => ({
    id: "manual", tenancy_id: T, resident_id: R, invoice_type: "rental", status, total: 1, period_start: "2026-12-01", period_end: end,
  });
  const planned = async (o: Parameters<typeof setup>[0]) =>
    (await plannedRent(setup(o).db.sb, T, { newTerm: NEW }))!.made.map((m) => [m.period.start, m.period.amount]);

  test("billed in full, even unpaid: nothing", async () => expect(await planned({ bills: [bill("2027-02-28")] })).toEqual([]));
  test("billed in part: the rest", async () => expect(await planned({ bills: [bill("2026-12-31")] })).toEqual([["2027-01-01", 1900]]));
  test("the initial payment covered all, or part, of it", async () => {
    expect(await planned({ advance: 4750 })).toEqual([]);
    expect(await planned({ advance: 2850 })).toEqual([["2026-12-01", 1900]]);
  });
  test("an earlier stay's payment never covers it", async () => {
    expect(await planned({ advance: 9999, notes: "Migrated · original record from before the system · from an earlier stay" })).toEqual([["2026-12-01", 2850]]);
  });
  test("the new term covered, at a higher rent: only the difference", () => {
    const credit = fullTermCredit("2026-10-01", NEW.start, 4750, 950);
    expect(buildPeriods({ ...terms, monthlyRent: 1000, firstPeriodCredit: credit })[0]!.amount).toBe(150);
  });
});

describe("dates", () => {
  test("extended again before the first bill is issued: two bills, no day missed", () => {
    expect(buildPeriods({ ...terms, tenancyEnd: "2027-04-30" }).map((p) => [p.start, p.end, p.amount])).toEqual([
      ["2026-12-01", "2027-02-28", 2850],
      ["2027-03-01", "2027-04-30", 1900],
    ]);
  });
  test("extended again after it: only the added months", () => {
    expect(buildPeriods({ ...terms, tenancyEnd: "2027-04-30" }, "2027-02-28").map((p) => p.amount)).toEqual([1900]);
  });
  test("due the 5th, or the first day of a term starting later", () => {
    expect(["2026-12-01", "2026-12-05", "2026-12-16"].map(fullTermDue)).toEqual(["2026-12-05", "2026-12-05", "2026-12-16"]);
  });
});

describe("Update Tenancy", () => {
  test("the rent before any rent terms is the initial invoice's, not RM0", async () => {
    expect(await rentInForce(setup().db.sb, R, T, "2026-11-30")).toEqual({ rent: 950, hasSchedule: false });
  });

  const event = (o: object = {}) => ({
    eventId: "e1", requestId: "r1", name: "Extension", date: NEW.start, at: "2026-11-01T00:00:00Z", tenancyId: T,
    flags: { room: false, unit: false, occupancy: false, date: "extension" }, rentBefore: 950, rent: 950, periodEnd: NEW.end,
    ipTotal: 0, plan: { newAgreement: false, scheduleA: false, scheduleC: false, accessCard: false }, mergeValues: {}, ...o,
  });
  const file = `tenancy-change/${R}/events.json`;

  test("settling makes the bill once; a change settled before this feature is left alone", async () => {
    for (const [o, count] of [[{}, 1], [{ rentApplied: true, docsMade: true, settledAt: "2026-11-27T00:00:00Z" }, 0]] as const) {
      const { db, tables, files } = setup();
      files[file] = [event({ date: "2099-12-01", periodEnd: "2100-02-28", ...o })];
      await processResident(db.sb, R);
      await processResident(db.sb, R);
      expect(rent(tables)).toHaveLength(count);
    }
  });

  test("cancelled: its rent terms go, its issued bill is voided, and it is not made again", async () => {
    const { db, tables, files } = setup();
    files[file] = [event({ rentApplied: true, settledAt: "2026-11-27T00:00:00Z" })];
    await ensureRentSchedule(db.sb, T, NEW);
    await syncScheduledRent(db.sb, T);
    const bill = rent(tables)[0]!;
    bill.status = "issued";
    const out = await cancelEvent(db.sb, R, "e1", "test", "Staff");
    expect(tables.rental_schedules).toEqual([]);
    expect(rent(tables)).toHaveLength(1);
    const voids = db.writes.filter((w) => w.what === "rpc void_invoice_to_credit").map((w) => (w.value as any).p_invoice);
    expect(voids).toEqual([bill.id]);
    expect(out.toCredit).toBe(100);
  });
});

describe("the Payments row's Bill button", () => {
  const first = { start: "2026-10-01", end: "2026-11-30", rent: 950, paidOnInitial: 0, charged: 0 };
  const octNov = { periodStart: "2026-10-01", total: 1900 };
  const decFeb = { periodStart: "2026-12-01", total: 2850 };

  test("a Rental invoice counts, paid or not", () => {
    expect(fullTermBalance({ ...first, rentBills: [octNov] })).toEqual({ total: 1900, billedAfter: 1900, short: 0 });
  });
  test("the end date moves to 28 Feb: RM2,850 left, then nothing once billed", () => {
    expect(fullTermBalance({ ...first, end: NEW.end, rentBills: [octNov] }).short).toBe(2850);
    expect(fullTermBalance({ ...first, end: NEW.end, rentBills: [octNov, decFeb] }).short).toBe(0);
  });
  test("a later term's bill never hides what the first term is short", () => {
    expect(fullTermBalance({ ...first, rentBills: [decFeb] }).short).toBe(1900);
  });
  test("a rent adjustment is not the term's rent", () => {
    expect(fullTermBalance({ ...first, rentBills: [{ periodStart: "", total: 50 }] }).short).toBe(1900);
  });
});
