import { staySchedule } from "@/data/properties";
import { SCHEDULES } from "@/lib/reference-data";

/**
 * A tenancy's rent, period by period, from the terms admin confirmed.
 *
 * Nothing here is guessed: without the rent, payment schedule and tenancy dates
 * there is no schedule. Each period becomes a scheduled invoice, billed
 * BILL_LEAD_DAYS before its due date. New bookings are due on the 5th
 * of the first uncovered month. Previously confirmed schedules keep their dates. When a schedule is edited,
 * rent already billed stays as it was and the schedule picks up the day after it.
 */

/** The terms admin confirms. */
export type ScheduleTerms = {
  monthlyRent: number;
  /** Advance money remaining in the first uncovered calendar month. */
  firstPeriodCredit?: number;
  frequency: string;
  firstPeriodStart: string;
  firstPeriodEnd: string;
  firstDueDate: string;
  tenancyEnd: string;
  /** the shortened last period's amount, as admin confirmed it */
  finalAmount: number | null;
};

export type RentalPeriod = {
  start: string;
  end: string;
  due: string;
  amount: number;
  /** shorter than a full cycle: its pro-rated amount, before any override */
  prorated: number | null;
  /** runs to the end of the tenancy */
  final: boolean;
};

// the payment schedules the resident form offers - one list, used everywhere
// - and monthly, which an invoice can be raised with
const CYCLE: Record<string, number> = Object.fromEntries(
  SCHEDULES.filter((s) => s.months > 0).map((s) => [s.value, s.months]),
);

/** Rent is billed this many days before its period starts. */
export const BILL_LEAD_DAYS = 14;

/** The day of the month rent is due, from the declaration's term 11. */
export const RENT_DUE_DAY = 5;

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** The 5th of the first month covered by a payment. */
/** Full term: the whole term is one bill, not a repeating one. */
export const isFullTerm = (frequency: string) => frequency === "full";

/** How many months one bill covers for a payment frequency (0 when it is not a repeating one). */
export function cycleMonths(frequency: string) {
  return CYCLE[frequency] ?? 0;
}

export function dueFor(start: string) {
  const [y, m] = start.slice(0, 10).split("-").map(Number);
  if (!y || !m) return start;
  return iso(new Date(Date.UTC(y, m - 1, RENT_DUE_DAY)));
}

/** A full term's one bill: the 5th, or its first day when it starts after the 5th. */
export const fullTermDue = (start: string) => (dueFor(start) < start ? start : dueFor(start));

export function shiftDate(
  date: string,
  { days = 0, months = 0 }: { days?: number; months?: number },
) {
  // months first, keeping the day of the month - the 31st lands on the last day
  // of a shorter month rather than spilling into the next - then the days
  const [y, m, day] = date.slice(0, 10).split("-").map(Number);
  const target = new Date(Date.UTC(y!, m! - 1 + months, 1));
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(day!, lastDay) + days);
  return iso(target);
}

export const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** Rent for part of a cycle: whole calendar months, and days of the rest. */
const prorate = (start: string, end: string, rent: number) =>
  Math.round(staySchedule(start, end, rent).reduce((n, s) => n + s.amount, 0) * 100) / 100;

/** A period's natural end: one cycle on, or the tenancy end for the full term. */
export function cycleEnd(start: string, frequency: string, tenancyEnd: string) {
  const cycle = CYCLE[frequency];
  if (!cycle || !start) return tenancyEnd;
  const end = shiftDate(start, { months: cycle, days: -1 });
  return tenancyEnd && end > tenancyEnd ? tenancyEnd : end;
}

/**
 * The periods from confirmed terms. `resumeAfter` is the end of the last period
 * already issued: the schedule starts the day after it, so issued rent is left
 * as it is.
 */
export function buildPeriods(terms: ScheduleTerms, resumeAfter = ""): RentalPeriod[] {
  const { monthlyRent: rent, frequency, firstPeriodStart, firstDueDate, tenancyEnd } = terms;
  if (!(rent > 0) || !frequency || !firstPeriodStart || !terms.firstPeriodEnd) return [];
  if (!firstDueDate || !tenancyEnd) return [];

  const cycle = CYCLE[frequency];
  let start = firstPeriodStart;
  let end = terms.firstPeriodEnd;
  if (resumeAfter && resumeAfter >= firstPeriodStart) {
    start = shiftDate(resumeAfter, { days: 1 });
    end = cycleEnd(start, frequency, tenancyEnd);
  }

  const periods: RentalPeriod[] = [];
  for (let guard = 0; start <= tenancyEnd && guard < 120; guard++) {
    if (end > tenancyEnd) end = tenancyEnd;
    const full = cycle ? end >= shiftDate(start, { months: cycle, days: -1 }) : false;
    const final = end >= tenancyEnd;
    // a full term is the whole of its own bill, never a shortened cycle
    const wholeTerm = isFullTerm(frequency);
    const prorated = full || wholeTerm ? null : prorate(start, end, rent);
    const beforeCredit = wholeTerm
      ? prorate(start, end, rent)
      : prorated === null
        ? rent * (cycle ?? 1)
        : final && terms.finalAmount !== null
          ? terms.finalAmount
          : prorated;
    const credit = start === firstPeriodStart ? (terms.firstPeriodCredit ?? 0) : 0;
    const amount = Math.max(0, Math.round((beforeCredit - credit) * 100) / 100);
    // Preserve previously confirmed schedules that were explicitly due after
    // their period. New booking terms always use the start-month due date.
    const legacyDue = firstDueDate > terms.firstPeriodEnd;
    const due = wholeTerm
      ? fullTermDue(start)
      : legacyDue
        ? dueFor(shiftDate(end, { days: 1 }))
        : dueFor(start);
    periods.push({ start, end, due, amount, prorated, final });
    if (final) break;
    // a full term extended again before its first bill: the added days are the next bill
    start = shiftDate(end, { days: 1 });
    end = cycleEnd(start, frequency, tenancyEnd);
  }
  return periods;
}

/** The day a period's invoice is billed. */
export const billOnFor = (due: string) => shiftDate(due, { days: -BILL_LEAD_DAYS });

/** Walk advance money through calendar months without turning cents into rounded days. */
function advanceCoverage(tenancyStart: string, tenancyEnd: string, advance: number, rent: number) {
  const from = tenancyStart.slice(0, 10);
  const to = tenancyEnd.slice(0, 10);
  if (!from || !to || !(rent > 0) || to < from) return { start: "", credit: 0 };
  let left = Math.max(0, Math.round(advance * 100));
  let cursor = from;
  for (const month of staySchedule(from, to, rent)) {
    const cost = Math.round(month.amount * 100);
    if (left < cost) return { start: cursor, credit: left / 100 };
    left -= cost;
    cursor = shiftDate(`${cursor.slice(0, 8)}01`, { months: 1 });
  }
  return { start: "", credit: 0 };
}

export function rentStartAfterAdvance(
  tenancyStart: string,
  tenancyEnd: string,
  advance: number,
  rent: number,
) {
  return advanceCoverage(tenancyStart, tenancyEnd, advance, rent).start;
}

/** First unpaid calendar cycle, with any partial advance preserved as money. */
export function firstRentPeriod(
  tenancyStart: string,
  tenancyEnd: string,
  frequency: string,
  advance: number,
  rent: number,
) {
  const none = { start: "", end: "", credit: 0 };
  const to = tenancyEnd.slice(0, 10);
  if (!CYCLE[frequency]) return none;
  const { start, credit } = advanceCoverage(tenancyStart, to, advance, rent);
  if (!start || start > to) return none;
  // A partial first month still belongs to that calendar billing cycle.
  const end = cycleEnd(`${start.slice(0, 8)}01`, frequency, to);
  return { start, end, credit };
}

/**
 * A full term extended or renewed (30 Nov 2026): what the initial payment paid
 * beyond the first term, at that term's own rent. Taken off the new term's
 * bill, so days already paid for are not billed again.
 */
export function fullTermCredit(tenancyStart: string, newTermStart: string, advance: number, rent: number) {
  const firstTerm = prorate(tenancyStart, shiftDate(newTermStart, { days: -1 }), rent);
  return Math.max(0, Math.round((advance - firstTerm) * 100) / 100);
}

/** Shared by the invoice editor, its PDF and the saved next-payment values. */
export function nextRentalPayment(input: {
  tenancyStart: string;
  tenancyEnd: string;
  frequency: string;
  monthlyRent: number;
  items: { kind: string; amount: number; quantity?: number }[];
}) {
  const advance = input.items
    .filter((line) => line.kind === "advance")
    .reduce((sum, line) => sum + Number(line.amount || 0) * Number(line.quantity ?? 1), 0);
  const first = firstRentPeriod(
    input.tenancyStart,
    input.tenancyEnd,
    input.frequency,
    advance,
    input.monthlyRent,
  );
  if (!first.start) return null;
  const amount = Math.max(
    0,
    Math.round((prorate(first.start, first.end, input.monthlyRent) - first.credit) * 100) / 100,
  );
  return { start: first.start, end: first.end, due: dueFor(first.start), amount };
}

/**
 * The next rent of someone already living here when they are brought into the
 * system (Migration 1). Brachtia's own rule, checked against admin's figures for
 * Batch 1 (Dani, 15 Oct 2026) - whole months only, never compared to the sen:
 *
 *   1. the pro-rated amount, when there is one, pays for the move-in month
 *   2. the advance rental pays whole months: advance / rent
 *   3. billing cycles run every 1/2/3/6/12 months from the first unpaid month
 *   4. every cycle that has started by `today` counts as paid (they are paid up
 *      to now); the next rent is the first cycle after today
 *   5. each bill is rent x its months, the last one too - no part-month by days
 *   6. due the 5th of the cycle's first month
 *
 * (A cent-level check once moved whole cycles: 429.02 paid against 429.03 left
 * January "unpaid" and put 00857's bill a month late.) Null when nothing is left
 * to bill. `finalAmount` is the last cycle's whole months, for the rent terms.
 */
export function nextRentAfter(input: {
  tenancyStart: string;
  tenancyEnd: string;
  frequency: string;
  monthlyRent: number;
  proratedRent: number;
  advanceRent: number;
  today: string;
}) {
  const cycle = CYCLE[input.frequency];
  const rent = input.monthlyRent;
  const start = input.tenancyStart.slice(0, 10);
  const end = input.tenancyEnd.slice(0, 10);
  if (!cycle || !(rent > 0) || !start || !end || end < start) return null;
  const monthOf = (iso: string) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1;
  const firstOf = (m: number) => `${Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, "0")}-01`;
  const lastMonth = monthOf(end);
  let m = monthOf(start);
  if (input.proratedRent > 0) m += 1;
  m += Math.max(0, Math.round((input.advanceRent || 0) / rent));
  const firstUnpaid = m;
  const today = input.today.slice(0, 10);
  while (m <= lastMonth && firstOf(m) <= today) m += cycle;
  if (m > lastMonth) return null;
  const months = Math.min(cycle, lastMonth - m + 1);
  const cycleEndIso = shiftDate(firstOf(m + months), { days: -1 });
  const finalMonths = ((lastMonth - firstUnpaid) % cycle) + 1;
  return {
    start: firstOf(m),
    end: cycleEndIso > end ? end : cycleEndIso,
    due: dueFor(firstOf(m)),
    amount: Math.round(rent * months * 100) / 100,
    finalAmount: Math.round(rent * finalMonths * 100) / 100,
  };
}

/* ------------------------------------------------- a room change mid-period */

/**
 * A room change with its own move date (Dani, 6 Oct 2026): the rent changes on
 * the day they move, not for the whole period. Each day is worth the month's
 * rent over the month's real number of days - 14 of November's 30 days at
 * RM 1,050 is RM 490.
 */
export type RentStep = {
  id: string;
  /** yyyy-mm-dd - the first day in the new room */
  from: string;
  oldRent: number;
  newRent: number;
  /** older steps only (before 7 Oct 2026): a cheaper room in a billed period, off the next rent invoice */
  credit?: number;
  /** what changed the rent - it names the invoice line: "new room", "renewal rate" */
  kind?: "room" | "renewal" | "extension";
};

const daysInMonth = (d: string) => {
  const [y, m] = d.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** what [from, to] comes to at `rent` a month, day by day: each day = rent / that month's days */
export function rentForDays(from: string, to: string, rent: number): number {
  if (!from || !to || to < from) return 0;
  let total = 0;
  for (let d = from, guard = 0; d <= to && guard < 4000; d = shiftDate(d, { days: 1 }), guard++) total += rent / daysInMonth(d);
  return round2(total);
}

/**
 * The rent for a whole stay, [start, end], at `rent` a month and each rent
 * change from its own day (Dani, 28 Oct 2026 - the agreement's "Total for whole
 * stay"). Priced day by day like every rent line (rentForDays), rounded month
 * by month as the invoices round: a stay from 27 Oct 2026 to 14 Mar 2027 at
 * RM 1,700 is 274.19 + 4 x 1,700 + 767.74 = 7,841.93.
 */
export function stayRent(start: string, end: string, rent: number, steps: RentStep[] = []): number {
  if (!start || !end || end < start) return 0;
  const sorted = [...steps].filter((s) => s.from).sort((a, b) => a.from.localeCompare(b.from));
  const rentOn = (d: string) => {
    const s = sorted.filter((x) => x.from <= d).at(-1);
    return s ? s.newRent : sorted.length ? sorted[0]!.oldRent : rent;
  };
  let total = 0;
  for (let from = start, guard = 0; from <= end && guard < 600; guard++) {
    const monthEnd = shiftDate(from.slice(0, 8) + "01", { months: 1, days: -1 });
    const to = monthEnd < end ? monthEnd : end;
    // a rent change inside the month splits it
    const cuts = sorted.map((x) => x.from).filter((d) => d > from && d <= to);
    let partStart = from;
    for (const cut of [...cuts, shiftDate(to, { days: 1 })]) {
      total += rentForDays(partStart, shiftDate(cut, { days: -1 }), rentOn(partStart));
      partStart = cut;
    }
    from = shiftDate(to, { days: 1 });
  }
  return round2(total);
}

/**
 * A full term's first term: its rent, what was billed after the initial payment
 * (as a charge, or a rent invoice for its days), and what nobody has billed
 * (30 Nov 2026). A rent invoice for a later term has its own row, so it is not
 * counted here; nor is one with no period (a rent adjustment).
 */
export function fullTermBalance(o: {
  start: string;
  end: string;
  rent: number;
  paidOnInitial: number;
  charged: number;
  rentBills: { periodStart: string; total: number }[];
}) {
  const total = rentForDays(o.start, o.end, o.rent);
  const rentBilled = o.rentBills
    .filter((b) => b.periodStart && b.periodStart.slice(0, 10) <= o.end)
    .reduce((n, b) => n + b.total, 0);
  const billedAfter = round2(o.charged + rentBilled);
  return { total, billedAfter, short: Math.max(0, round2(total - o.paidOnInitial - billedAfter)) };
}

export type StepSplit = {
  /** the days before the move, at the old rent - "" when the period starts in the new room */
  before: { start: string; end: string; amount: number } | null;
  /** the rest of the period, in the new room */
  after: { start: string; end: string; amount: number } | null;
  /** the period's amount once split */
  amount: number;
};

/**
 * A rent period, as built at the new rent, split at the move date: the days
 * before it at the old rent, the rest as it was. A period wholly after the move
 * is unchanged; one wholly before it is all at the old rent.
 */
export function splitAtStep(p: { start: string; end: string; amount: number }, step: RentStep): StepSplit {
  if (!step.from || step.from <= p.start) return { before: null, after: { start: p.start, end: p.end, amount: p.amount }, amount: p.amount };
  const lastOld = step.from > p.end ? p.end : shiftDate(step.from, { days: -1 });
  const atOld = rentForDays(p.start, lastOld, step.oldRent);
  const sameDaysAtNew = rentForDays(p.start, lastOld, step.newRent);
  const amount = Math.max(0, round2(p.amount - sameDaysAtNew + atOld));
  if (step.from > p.end) return { before: { start: p.start, end: p.end, amount }, after: null, amount };
  return {
    before: { start: p.start, end: lastOld, amount: atOld },
    after: { start: step.from, end: p.end, amount: round2(amount - atOld) },
    amount,
  };
}

/**
 * A move falling in a period already billed at the old rent: what the rest of
 * that period owes on top (above 0, an adjustment invoice) or back (below 0,
 * off the next rent invoice).
 */
export function billedDifference(p: { start: string; end: string }, step: RentStep): number {
  if (!step.from || step.from > p.end) return 0;
  const from = step.from > p.start ? step.from : p.start;
  return round2(rentForDays(from, p.end, step.newRent) - rentForDays(from, p.end, step.oldRent));
}

/* ------------------------------------------- several rent changes, one tenancy */

export type StepSegment = { start: string; end: string; amount: number; rent: number; label: string };

const segmentLabel = (s: RentStep | null, first: RentStep | undefined) =>
  s ? (s.kind === "renewal" ? "renewal rate" : s.kind === "extension" ? "extension" : "new room") : first?.kind === "room" || !first?.kind ? "previous room" : "current rate";

/**
 * A rent period, as built at the final rent, split at every rent change
 * inside it (agreed 7 Oct 2026: a room change on 11 Nov and a renewal on
 * 1 Dec are two changes). Each part is priced by its real days; the part at
 * the final rent keeps what is left of the period's own amount, so any
 * advance-rent credit on it stays.
 * No change inside the period, and the period at the final rent: null.
 */
export function splitAtSteps(p: { start: string; end: string; amount: number }, steps: RentStep[], finalRent: number): { segments: StepSegment[]; amount: number } | null {
  const sorted = [...steps].filter((s) => s.from).sort((a, b) => a.from.localeCompare(b.from));
  if (!sorted.length) return null;
  const rentOn = (d: string) => {
    const s = sorted.filter((x) => x.from <= d).at(-1) ?? null;
    return { step: s, rent: s ? s.newRent : sorted[0]!.oldRent };
  };
  const cuts = sorted.map((s) => s.from).filter((d) => d > p.start && d <= p.end);
  const starts = [p.start, ...cuts];
  const parts = starts.map((start, i) => {
    const end = i + 1 < starts.length ? shiftDate(starts[i + 1]!, { days: -1 }) : p.end;
    const { step, rent } = rentOn(start);
    return { start, end, rent, label: segmentLabel(step, sorted[0]) };
  });
  if (parts.every((x) => Math.abs(x.rent - finalRent) < 0.005)) return null;
  let amount = p.amount;
  for (const x of parts) if (Math.abs(x.rent - finalRent) >= 0.005) amount += rentForDays(x.start, x.end, x.rent) - rentForDays(x.start, x.end, finalRent);
  amount = Math.max(0, round2(amount));
  // the parts at other rents by their days; the rest of the amount to the last part at the final rent
  const atFinal = parts.map((x, i) => (Math.abs(x.rent - finalRent) < 0.005 ? i : -1)).filter((i) => i >= 0);
  const lastFinal = atFinal.at(-1) ?? -1;
  const segments = parts.map((x, i) => ({ ...x, amount: i === lastFinal ? 0 : rentForDays(x.start, x.end, x.rent) }));
  if (lastFinal >= 0) segments[lastFinal]!.amount = round2(amount - segments.reduce((n, x, i) => (i === lastFinal ? n : n + x.amount), 0));
  else amount = round2(segments.reduce((n, x) => n + x.amount, 0));
  return { segments, amount };
}
