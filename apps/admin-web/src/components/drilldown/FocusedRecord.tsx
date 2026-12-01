import * as React from "react";

/** The record a dashboard drill-down pointed at, shown above its list page (receipts and
 *  expenses have no page of their own). */
export function FocusedRecord({ fields }: { fields: { label: string; value: React.ReactNode }[] }) {
  return (
    <div className="card min-w-0 border-l-4 p-4 print:hidden" style={{ borderLeftColor: "var(--theme-primary)" }} data-testid="focused-record">
      <p className="mb-2 text-[0.6875rem] font-semibold uppercase tracking-wider text-gray-500">Selected record</p>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 sm:grid-cols-3">
        {fields.map((f) => (
          <div key={f.label} className="min-w-0">
            <dt className="text-[0.625rem] uppercase tracking-wider text-gray-400">{f.label}</dt>
            <dd className="break-words text-sm text-gray-800">{f.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
