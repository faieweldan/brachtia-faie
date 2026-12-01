import type { DashInvoice, DashPayment, DepositLine } from "@/lib/dashboard-money";

/**
 * Which residence each record on the dashboard belongs to - the Property
 * filter (Dani, 1 Dec 2026). The server sends one map; every card filters its
 * own rows by it, so a new card only has to carry its links.
 *
 * A record is placed by the first link that is known: its unit, its bed, its
 * tenancy, its resident, its booking.
 */
export type Places = {
  residences: { id: string; name: string }[];
  unit: Record<string, string>;
  bed: Record<string, string>;
  tenancy: Record<string, string>;
  resident: Record<string, string>;
  enquiry: Record<string, string>;
};

export type PlaceKeys = {
  unitId?: string;
  bedId?: string;
  tenancyId?: string;
  residentId?: string;
  enquiryId?: string;
};

export function residenceOf(p: Places, k: PlaceKeys): string {
  return (
    (k.unitId && p.unit[k.unitId]) ||
    (k.bedId && p.bed[k.bedId]) ||
    (k.tenancyId && p.tenancy[k.tenancyId]) ||
    (k.residentId && p.resident[k.residentId]) ||
    (k.enquiryId && p.enquiry[k.enquiryId]) ||
    ""
  );
}

/** "Is this record in the chosen residence?" - every record when none is chosen. */
export const inResidence =
  (p: Places | undefined, residenceId: string) =>
  (k: PlaceKeys): boolean =>
    !residenceId || !p || residenceOf(p, k) === residenceId;

/** The money cards' rows in one residence: its invoices, the payments on them, its deposits. */
export function moneyIn<
  T extends { invoices: DashInvoice[]; payments: DashPayment[]; deposits: DepositLine[] },
>(data: T, keep: (k: PlaceKeys) => boolean): T {
  const invoices = data.invoices.filter(keep);
  const ids = new Set(invoices.map((i) => i.id));
  return {
    ...data,
    invoices,
    payments: data.payments.filter((p) => ids.has(p.invoiceId)),
    deposits: data.deposits.filter(keep),
  };
}
