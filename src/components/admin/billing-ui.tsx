import type { ReactNode } from "react";

import { TONE, collectedPct, type Tone } from "@/lib/billing-tone";
import { money } from "@/lib/ops-store";

/**
 * The pieces both money pages are built from - a resident's Payments tab and
 * Collections - so the two read as one system and cannot drift apart. The
 * colours and the arithmetic are in billing-tone.ts.
 */

export function TonePill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex shrink-0 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ${TONE[tone].pill}`}
    >
      {children}
    </span>
  );
}

export function Figure({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: Tone | undefined;
}) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`mt-0.5 text-2xl font-semibold tabular-nums ${TONE[tone ?? "idle"].text}`}>
        {value}
      </p>
    </div>
  );
}

/** A thin bar of how much is in. `small` sits under a number in a table row. */
export function PaidBar({ pct, small = false }: { pct: number; small?: boolean }) {
  return (
    <div
      className={`overflow-hidden rounded-full bg-muted ${small ? "mt-1 h-1 w-20" : "mt-4 h-1.5"}`}
      role="progressbar"
      aria-label="Collected"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className="h-full rounded-full bg-emerald-600 transition-[width] duration-500"
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

/** One part of a SplitBar: its name, its money and its colour (a bg- class). */
export type BarPart = { key: string; label: string; amount: number; color: string };

/**
 * A whole split into parts: one bar, and a key under it naming each part, so
 * colour is never the only key (dashboard money cards, 1 Dec 2026). The
 * percentages are of the parts' own sum. `amounts={false}` shows the share only.
 */
export function SplitBar({
  parts,
  label,
  amounts = true,
  format = money,
}: {
  parts: BarPart[];
  label: string;
  amounts?: boolean;
  /** how an amount reads - money, or a count */
  format?: (n: number) => string;
}) {
  const total = parts.reduce((n, p) => n + Math.max(0, p.amount), 0);
  const pct = (n: number) => `${total > 0 ? ((Math.max(0, n) / total) * 100).toFixed(1) : "0.0"}%`;
  return (
    <>
      <div className="mt-4 flex h-2.5 overflow-hidden rounded-full bg-muted" role="img" aria-label={label}>
        {total > 0
          ? parts.map((p) =>
              p.amount > 0 ? <span key={p.key} className={p.color} style={{ width: pct(p.amount) }} /> : null,
            )
          : null}
      </div>
      {/* with amounts: one row per part, the money lined up on the right; shares only: one line */}
      <ul className={`mt-2.5 text-xs ${amounts ? "space-y-1.5" : "flex flex-wrap gap-x-4 gap-y-1.5"}`}>
        {parts.map((p) => (
          <li key={p.key} className="flex items-center justify-between gap-3 whitespace-nowrap tabular-nums">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <span className={`size-2 shrink-0 rounded-sm ${p.color}`} aria-hidden />
              {p.label}
              {amounts ? null : <span className="font-semibold text-brand-deep">{pct(p.amount)}</span>}
            </span>
            {amounts ? (
              <span>
                <span className="font-semibold text-brand-deep">{format(p.amount)}</span>
                <span className="ml-1.5 inline-block w-12 text-right text-muted-foreground">{pct(p.amount)}</span>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </>
  );
}

/** How much of what was billed is in: a bar, a line of context, and the percentage. */
export function CollectedBar({
  billed,
  collected,
  children,
}: {
  billed: number;
  collected: number;
  children?: ReactNode;
}) {
  const pct = collectedPct(billed, collected);
  return (
    <>
      {billed > 0 ? <PaidBar pct={pct} /> : null}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>{children}</span>
        {billed > 0 ? <span className="tabular-nums">{pct}%</span> : null}
      </div>
    </>
  );
}
