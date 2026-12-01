import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, CalendarDays, FileSignature, Inbox, ListChecks } from "lucide-react";
import { lazy, Suspense, useState, type ReactNode } from "react";

import { adminOverview } from "@/lib/admin.functions";
import { adminWorkQueue } from "@/lib/work-queue.functions";
import { formatSlot } from "@/lib/slots";
import { Panel } from "@/components/admin/ops-ui";
import { Dropdown } from "@/components/admin/Dropdown";
import { dashboardMoney } from "@/lib/dashboard-money.functions";
import { moneyIn } from "@/lib/dashboard-places";
import { RevenueCards } from "@/components/admin/RevenueCards";
import { RentDueSchedule } from "@/components/admin/RentDueSchedule";
import { useKeep, usePlaces } from "@/components/admin/dashboard-data";
// the monthly charts and the bookings cards load after the money cards: the chart library is large
const MonthlyCharts = lazy(() => import("@/components/admin/MonthlyCharts"));
const BookingsTenancies = lazy(() => import("@/components/admin/BookingsTenancies"));
import { klToday } from "@/lib/kl-date";
import { useOps } from "@/lib/ops-store";

const TASK_LABEL: Record<string, string> = {
  agreement: "Agreements",
  checkin: "Check-ins",
  stamping: "Stamping",
  payment: "Payments",
  hold: "Room holds",
};

export const Route = createFileRoute("/admin/")({
  head: () => ({
    meta: [
      { title: "Revenue overview | Brachtia Homes staff" },
      { name: "description", content: "Brachtia Homes staff revenue overview, rent due, bookings and deposits held." },
      { property: "og:title", content: "Revenue overview | Brachtia Homes staff" },
      { property: "og:description", content: "Brachtia Homes staff revenue overview, rent due, bookings and deposits held." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: Dashboard,
});

function Dashboard() {
  const { data, isLoading } = useQuery({
    queryKey: ["admin", "overview"],
    queryFn: () => adminOverview(),
  });
  // the same list the Tasks badge counts, so the two never differ
  const { data: queue } = useQuery({
    queryKey: ["admin", "work-queue"],
    queryFn: () => adminWorkQueue(),
  });
  const ops = useOps();
  // the Property filter: "" is every residence (Dani, 1 Dec 2026)
  const [property, setProperty] = useState("");
  const places = usePlaces();
  const openTasks = ops.tasks.filter((t) => t.status === "open");
  const toBook = ((data as any)?.checkinsToBook ?? []) as {
    id: string;
    full_name: string;
    remind: boolean;
  }[];
  const byType = openTasks.reduce<Record<string, number>>((acc, t) => {
    acc[t.type] = (acc[t.type] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-brand-deep">Revenue overview</h1>
          <p className="text-sm text-muted-foreground">What is held now and what is due next.</p>
        </div>
        <label className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
          Property
          <Dropdown
            value={property}
            onChange={(e) => setProperty(e.target.value)}
            aria-label="Filter the dashboard by property"
            className="h-9 min-w-56 rounded-full border border-border bg-card px-3 text-sm"
          >
            <option value="">All properties</option>
            {(places.data?.residences ?? []).map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Dropdown>
        </label>
      </div>

      <MoneyCards property={property} />

      {/* the day-to-day counts: kept small, below the money */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Metric
          to="/admin/bookings"
          icon={<Inbox className="size-4" />}
          label="Open enquiries"
          value={isLoading ? "—" : String((data as any)?.newEnquiries ?? 0)}
        />
        <Metric
          to="/admin/appointments"
          icon={<CalendarDays className="size-4" />}
          label="Pending appointments"
          value={isLoading ? "—" : String((data as any)?.pendingAppointments ?? 0)}
        />
        <Metric
          to="/admin/tasks"
          icon={<FileSignature className="size-4" />}
          label="Agreements to stamp"
          value={queue ? String(queue.filter((w) => w.kind === "stamping").length) : "—"}
        />
        <Metric
          to="/admin/tasks"
          icon={<ListChecks className="size-4" />}
          label="Open tasks"
          value={queue ? String(queue.length) : "—"}
        />
      </div>

      <div className="rounded-2xl border border-border bg-card p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-brand-deep">Action needed</h2>
          <Link to="/admin/tasks" className="text-xs font-medium text-brand hover:underline">
            View all tasks
          </Link>
        </div>
        {openTasks.length === 0 && toBook.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">Nothing outstanding.</p>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2">
            {/* moving in within the week with no arrival time - the website
                does not remind them itself yet, so the admin does */}
            {toBook.map((r) => (
              <Link
                key={r.id}
                to="/admin/residents/$id"
                params={{ id: r.id }}
                title={r.remind ? "Asked to be reminded" : "Has not chosen a time"}
                className="rounded-full border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-900 hover:border-amber-400"
              >
                Check-in to book · {r.full_name || "Resident"}
              </Link>
            ))}
            {Object.entries(byType).map(([type, count]) => (
              <Link
                key={type}
                to="/admin/tasks"
                className="rounded-full border border-border bg-muted px-3 py-1.5 text-xs font-medium text-foreground hover:border-brand/40"
              >
                {TASK_LABEL[type] ?? type} · {count}
              </Link>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-border bg-card p-5">
        <h2 className="text-sm font-semibold text-brand-deep">Next appointments</h2>
        <div className="mt-3 divide-y divide-border text-sm">
          {((data as any)?.upcoming ?? []).length === 0 ? (
            <p className="text-muted-foreground">Nothing scheduled yet.</p>
          ) : (
            ((data as any)?.upcoming ?? []).map((a: any) => (
              <div key={a.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate font-medium text-foreground">{a.full_name}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {a.residence_name} · {a.mode === "virtual" ? "Virtual" : "In person"}
                  </p>
                </div>
                <p className="whitespace-nowrap text-xs text-muted-foreground">
                  {new Date(a.starts_at).toLocaleDateString("en-MY", {
                    day: "numeric",
                    month: "short",
                  })}{" "}
                  · {formatSlot(a.starts_at)}
                </p>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

function Metric({
  to,
  icon,
  label,
  value,
}: {
  to: string;
  icon: ReactNode;
  label: string;
  value: string;
}) {
  return (
    <Link
      to={to}
      className="rounded-2xl border border-border bg-card px-4 py-3 transition-colors hover:border-brand/40"
    >
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {icon} {label}
      </p>
      <p className="mt-1 text-xl font-semibold tabular-nums text-brand-deep">{value}</p>
    </Link>
  );
}

/**
 * Money at a glance: the three money cards and the two monthly charts, then
 * Bookings & Tenancies beside the rent due by month (1 Dec 2026). Every card
 * reads only the property chosen.
 */
function MoneyCards({ property }: { property: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["admin", "dashboard-money"],
    queryFn: () => dashboardMoney(),
  });
  const keep = useKeep(property);
  // Malaysia's date, not London's - before 8 a.m. they differ (kl-date.ts)
  const today = klToday();
  const shown = data ? moneyIn(data, keep) : undefined;

  if (isError)
    return (
      <Panel>
        <p className="flex items-center gap-2 text-sm text-rose-700">
          <AlertCircle className="size-4" /> The money figures could not be loaded.
          <button type="button" onClick={() => refetch()} className="font-medium underline">
            Try again
          </button>
        </p>
      </Panel>
    );

  return (
    <div className="space-y-4">
      <RevenueCards data={shown} isLoading={isLoading} today={today} />
      <Suspense fallback={null}>
        <MonthlyCharts today={today} property={property} />
      </Suspense>
      <div className="grid items-start gap-4 lg:grid-cols-[1.25fr_0.9fr]">
        <Suspense fallback={null}>
          <BookingsTenancies today={today} property={property} />
        </Suspense>
        <RentDueSchedule invoices={shown?.invoices ?? []} isLoading={isLoading} today={today} />
      </div>
    </div>
  );
}
