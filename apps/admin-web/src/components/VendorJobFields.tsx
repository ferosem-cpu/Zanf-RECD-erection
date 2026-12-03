"use client";

export interface VendorOption {
  id: string;
  name: string;
}

export interface VendorJobValue {
  vendorId: string;
  dueDate: string;
  vendorNotes: string;
}

export const emptyVendorJob: VendorJobValue = { vendorId: "", dueDate: "", vendorNotes: "" };

/** Manager-only fields that give a work order to an external vendor. */
export function VendorJobFields({ value, vendors, onChange }: { value: VendorJobValue; vendors: VendorOption[]; onChange: (v: VendorJobValue) => void }) {
  return (
    <div className="space-y-3 rounded-lg border border-gray-200 p-3" data-testid="vendor-job-fields">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-medium text-gray-500 mb-1">Assign to vendor</label>
          <select className="field w-full" value={value.vendorId} onChange={(e) => onChange({ ...value, vendorId: e.target.value })}>
            <option value="">No vendor</option>
            {vendors.map((v) => (
              <option key={v.id} value={v.id}>{v.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-500 mb-1">Due date</label>
          <input type="date" className="field w-full" value={value.dueDate} onChange={(e) => onChange({ ...value, dueDate: e.target.value })} />
        </div>
      </div>
      {value.vendorId && (
        <div>
          <label className="block text-xs font-medium text-gray-500 mb-1">Notes to the vendor (they can read this and the instructions)</label>
          <textarea rows={2} className="field w-full" value={value.vendorNotes} onChange={(e) => onChange({ ...value, vendorNotes: e.target.value })} />
        </div>
      )}
    </div>
  );
}
