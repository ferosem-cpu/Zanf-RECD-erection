import * as React from "react";
import Link from "next/link";
import { allowedHref, financeRecordHref, pretty } from "@/lib/dashboardDrilldown";
import { formatDate, formatINR, statusPillClass, BILL_STATUS_LABEL, INVOICE_STATUS_LABEL, PAYMENT_METHOD_LABEL } from "@/lib/finance";

// Detail lists behind the dashboard numbers. A link is rendered only when the user can open the
// target page (same route map as the navigation); otherwise the same text is shown plain.

export interface SiteItem {
  id: string; siteName: string | null; orderNumber: string; customerName: string; stage: string;
  engineer: string | null; vendor: string | null; updatedAt: string; archived: boolean;
}
export interface ComplaintItem {
  id: string; ticketNumber: string; category: string; severity: string; status: string; createdAt: string; assignedTo: string | null;
  siteId: string | null; siteName: string | null; orderNumber: string | null; customerName: string | null;
}
export interface FinanceItem {
  id: string; kind: "invoice" | "bill" | "payment" | "expense"; title: string; party: string | null; amount: string; total?: string;
  date: string; dueDate?: string | null; status?: string | null; method?: string | null; overdue?: boolean;
  siteId: string | null; siteName: string | null; orderNumber: string | null; invoices?: { id: string; invoiceNumber: string }[];
}

function MaybeLink({ href, perms, className, children }: { href: string; perms: readonly string[]; className?: string; children: React.ReactNode }) {
  const allowed = allowedHref(perms, href);
  if (!allowed) return <span className={className}>{children}</span>;
  return <Link href={allowed} className={`${className ?? ""} record-link`}>{children}</Link>;
}

export function EmptyState({ message }: { message: string }) {
  return <div className="card p-8 text-center text-sm text-gray-400" data-testid="drill-empty">{message}</div>;
}

interface Field { label: string; value: React.ReactNode }

function RecordCard({ title, subtitle, right, pill, fields }: { title: React.ReactNode; subtitle?: React.ReactNode; right?: React.ReactNode; pill?: React.ReactNode; fields: Field[] }) {
  return (
    <li className="card min-w-0 p-4" data-testid="drill-record">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="break-words text-sm font-semibold text-gray-900">{title}</div>
          {subtitle && <div className="break-words text-xs text-gray-500">{subtitle}</div>}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          {right && <div className="text-sm font-semibold tabular-nums text-gray-900">{right}</div>}
          {pill}
        </div>
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5">
        {fields.map((f) => (
          <div key={f.label} className="min-w-0">
            <dt className="text-[0.625rem] uppercase tracking-wider text-gray-400">{f.label}</dt>
            <dd className="break-words text-xs text-gray-700">{f.value}</dd>
          </div>
        ))}
      </dl>
    </li>
  );
}

const List = ({ children }: { children: React.ReactNode }) => <ul className="grid grid-cols-1 xl:grid-cols-2 gap-3">{children}</ul>;

export function SiteList({ sites, perms, empty }: { sites: SiteItem[]; perms: readonly string[]; empty: string }) {
  if (sites.length === 0) return <EmptyState message={empty} />;
  return (
    <List>
      {sites.map((s) => (
        <RecordCard
          key={s.id}
          title={<MaybeLink href={`/sites/${s.id}`} perms={perms}>{s.siteName || "Unnamed site"}</MaybeLink>}
          subtitle={s.customerName}
          pill={s.archived ? <span className="status-pill status-pill-warning">Archived</span> : null}
          fields={[
            { label: "Order", value: <MaybeLink href={`/sites/${s.id}`} perms={perms}>{s.orderNumber}</MaybeLink> },
            { label: "Stage", value: s.stage },
            { label: "Engineer", value: s.engineer ?? "Unassigned" },
            { label: "Vendor", value: s.vendor ?? "Unassigned" },
            { label: "Last update", value: formatDate(s.updatedAt) },
          ]}
        />
      ))}
    </List>
  );
}

export function ComplaintList({ complaints, perms, empty }: { complaints: ComplaintItem[]; perms: readonly string[]; empty: string }) {
  if (complaints.length === 0) return <EmptyState message={empty} />;
  return (
    <List>
      {complaints.map((c) => (
        <RecordCard
          key={c.id}
          title={<MaybeLink href={`/complaints?open=${c.id}`} perms={perms}>{c.ticketNumber}</MaybeLink>}
          subtitle={c.customerName ?? "No customer linked"}
          pill={<span className="status-pill status-pill-warning">{pretty(c.status)}</span>}
          fields={[
            { label: "Site", value: c.siteId ? <MaybeLink href={`/sites/${c.siteId}`} perms={perms}>{c.siteName || "Unnamed site"}</MaybeLink> : "-" },
            { label: "Order", value: c.orderNumber ?? "-" },
            { label: "Category", value: pretty(c.category) },
            { label: "Severity", value: pretty(c.severity) },
            { label: "Assigned to", value: c.assignedTo ?? "Unassigned" },
            { label: "Raised", value: formatDate(c.createdAt) },
          ]}
        />
      ))}
    </List>
  );
}

const PARTY_LABEL = { invoice: "Customer", bill: "Vendor", payment: "Customer", expense: "Description" } as const;
const DATE_LABEL = { invoice: "Invoice date", bill: "Bill date", payment: "Received", expense: "Spent on" } as const;

export function FinanceList({ rows, perms, empty }: { rows: FinanceItem[]; perms: readonly string[]; empty: string }) {
  if (rows.length === 0) return <EmptyState message={empty} />;
  return (
    <List>
      {rows.map((r) => {
        const labels = r.kind === "bill" ? BILL_STATUS_LABEL : INVOICE_STATUS_LABEL;
        const fields: Field[] = [{ label: DATE_LABEL[r.kind], value: formatDate(r.date) }];
        if (r.kind === "invoice" || r.kind === "bill") {
          fields.push({ label: "Due", value: r.dueDate ? formatDate(r.dueDate) : "No due date" });
          if (r.total !== undefined) fields.push({ label: "Document total", value: formatINR(r.total) });
        } else if (r.method) {
          fields.push({ label: "Method", value: PAYMENT_METHOD_LABEL[r.method] ?? r.method });
        }
        if (r.siteId) fields.push({ label: "Site", value: <MaybeLink href={`/sites/${r.siteId}`} perms={perms}>{r.siteName || "Unnamed site"}</MaybeLink> });
        if (r.orderNumber) fields.push({ label: "Order", value: r.orderNumber });
        if (r.invoices?.length) {
          fields.push({
            label: "Against invoices",
            value: r.invoices.map((i, n) => (
              <React.Fragment key={i.id}>
                {n > 0 && ", "}
                <MaybeLink href={financeRecordHref("invoice", i.id)} perms={perms}>{i.invoiceNumber}</MaybeLink>
              </React.Fragment>
            )),
          });
        }
        return (
          <RecordCard
            key={r.id}
            title={<MaybeLink href={financeRecordHref(r.kind, r.id)} perms={perms}>{r.title}</MaybeLink>}
            subtitle={r.party ? `${PARTY_LABEL[r.kind]}: ${r.party}` : undefined}
            right={formatINR(r.amount)}
            pill={
              r.overdue ? <span className="status-pill status-pill-error">Overdue</span>
                : r.status ? <span className={statusPillClass(r.status)}>{labels[r.status] ?? pretty(r.status)}</span> : null
            }
            fields={fields}
          />
        );
      })}
    </List>
  );
}
