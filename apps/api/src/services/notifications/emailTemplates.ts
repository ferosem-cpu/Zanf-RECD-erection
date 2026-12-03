const BRAND = "Zan-F Power Systems";

interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

function wrap(bodyHtml: string): string {
  return `<div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto;"><h2 style="color: #111827;">${BRAND}</h2>${bodyHtml}</div>`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Dates in notices are shown in India time; the server clock decides every deadline. */
function istDateTime(value: unknown, withTime = true): string {
  const date = value ? new Date(String(value)) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  const text = date.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric",
    ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
  });
  return withTime ? text + " IST" : text;
}

/** A short notice: a heading line plus detail lines, escaped once here. */
function notice(subject: string, heading: string, lines: (string | null)[]): RenderedEmail {
  const detail = lines.filter((l): l is string => !!l);
  return {
    subject: `${BRAND} — ${subject}`,
    text: [heading, ...detail].join("\n"),
    html: wrap(`<p>${escapeHtml(heading)}</p>` + detail.map((l) => `<p style="margin: 4px 0; color: #374151;">${escapeHtml(l)}</p>`).join("")),
  };
}

/** Vendor portal notices (plan section 8). Only the listed payload fields are ever shown. */
function renderVendorEmail(templateKey: string, data: Record<string, unknown>): RenderedEmail | null {
  const s = (key: string) => String(data[key] ?? "");
  const words = (key: string) => s(key).replace(/_/g, " ");
  const portal = "Sign in to the vendor portal for details.";
  switch (templateKey) {
    case "vendor_job_assigned":
      return notice(`new job ${s("workOrderNumber")}`, "You have a new job.", [
        `${s("workOrderNumber")}: ${s("title")}`,
        s("siteName") ? `Site: ${s("siteName")}` : null,
        data.dueDate ? `Due: ${istDateTime(data.dueDate, false)}` : null,
        portal,
      ]);
    case "vendor_job_updated":
      return notice(`job ${s("workOrderNumber")} changed`, "One of your jobs has changed.", [`${s("workOrderNumber")}: ${s("title")}`, portal]);
    case "vendor_rfq_invited":
      return notice(`request for quote ${s("rfqNumber")}`, "You are invited to quote.", [
        `${s("rfqNumber")}: ${s("title")}`,
        data.dueAt ? `Quote by: ${istDateTime(data.dueAt)}` : null,
        portal,
      ]);
    case "vendor_rfq_changed":
      return notice(`request for quote ${s("rfqNumber")} ${words("change")}`, `Request for quote ${s("rfqNumber")} was ${words("change")}.`, [portal]);
    case "vendor_rfq_result":
      return notice(
        `request for quote ${s("rfqNumber")}`,
        s("result") === "awarded" ? `Request for quote ${s("rfqNumber")} has been awarded to you.` : `Request for quote ${s("rfqNumber")} was not awarded to you.`,
        [portal],
      );
    case "staff_quote_received":
      return notice(`quote received for ${s("rfqNumber")}`, `${s("vendorName")} sent a quote (revision ${s("revision")}).`, ["Open RFQs in the app to compare."]);
    case "staff_vendor_job_status":
      return notice(`job ${s("workOrderNumber")}: ${words("status")}`, `${s("vendorName")} moved ${s("workOrderNumber")} to ${words("status")}.`, []);
    default:
      return null;
  }
}

/**
 * Renders subject/text/html for a notification templateKey. Bespoke copy for the templates
 * users actually read closely (OTP sign-in, site stage updates, vendor site assignment).
 * Every other key falls through to a generic rendering of its data so nothing silently fails
 * to send, without guessing at copy/tone for templates nobody asked to have written yet.
 */
export function renderEmail(templateKey: string, data: Record<string, unknown>): RenderedEmail {
  if (templateKey === "otp_code") {
    const code = String(data.code ?? "");
    const context = data.orderNumber ? ` for order ${data.orderNumber}` : "";
    return {
      subject: `Your ${BRAND} sign-in code`,
      text: `Your one-time sign-in code${context} is: ${code}\n\nThis code expires in 10 minutes. If you didn't request this, you can ignore this email.`,
      html: wrap(`
        <p>Your one-time sign-in code${context} is:</p>
        <p style="font-size: 28px; font-weight: 700; letter-spacing: 6px; color: #111827; margin: 16px 0;">${code}</p>
        <p style="color: #6b7280; font-size: 13px;">This code expires in 10 minutes. If you didn't request this, you can ignore this email.</p>
      `),
    };
  }

  if (templateKey === "site_stage_updated") {
    const stage = String(data.stage ?? "");
    const status = String(data.status ?? "");
    const comment = data.comment ? String(data.comment) : null;
    const orderNumber = data.orderNumber ? String(data.orderNumber) : null;
    const address = data.address ? String(data.address) : null;
    const companyName = data.companyName ? String(data.companyName) : null;
    const recdUnits = Array.isArray(data.recdUnits) ? data.recdUnits.map((u) => String(u)) : [];

    const siteDetailLines = [
      orderNumber ? `Order: ${orderNumber}` : null,
      companyName ? `Site: ${companyName}` : null,
      address ? `Address: ${address}` : null,
      recdUnits.length ? `RECD unit(s): ${recdUnits.join(", ")}` : null,
    ].filter((l): l is string => l !== null);

    const siteDetailHtml = siteDetailLines.length
      ? `<div style="background: #f9fafb; border-radius: 6px; padding: 10px 14px; margin: 12px 0; font-size: 13px; color: #374151;">
          ${[
            orderNumber ? `<div><strong>Order:</strong> ${escapeHtml(orderNumber)}</div>` : "",
            companyName ? `<div><strong>Site:</strong> ${escapeHtml(companyName)}</div>` : "",
            address ? `<div><strong>Address:</strong> ${escapeHtml(address)}</div>` : "",
            recdUnits.length ? `<div><strong>RECD unit(s):</strong> ${escapeHtml(recdUnits.join(", "))}</div>` : "",
          ].join("")}
        </div>`
      : "";

    return {
      subject: `${BRAND} — installation update: ${stage}${orderNumber ? ` (${orderNumber})` : ""}`,
      text: `Your installation has moved to a new stage.\n\nStage: ${stage}\nStatus: ${status}${comment ? `\nNote: ${comment}` : ""}${siteDetailLines.length ? `\n\n${siteDetailLines.join("\n")}` : ""}`,
      html: wrap(`
        <p>Your installation has moved to a new stage:</p>
        <p style="font-size: 20px; font-weight: 700; color: #111827; margin: 12px 0 4px;">${escapeHtml(stage)}</p>
        <p style="color: #6b7280; margin: 0 0 12px;">${escapeHtml(status)}</p>
        ${comment ? `<p style="font-size: 14px; color: #374151; border-left: 3px solid #e5e7eb; padding-left: 10px;">${escapeHtml(comment)}</p>` : ""}
        ${siteDetailHtml}
      `),
    };
  }

  if (templateKey === "new_order_placed") {
    const orderNumber = String(data.orderNumber ?? "");
    const customer = String(data.customer ?? "");
    const product = String(data.product ?? "");
    const quantity = data.quantity != null ? String(data.quantity) : null;
    const notes = data.notes ? String(data.notes) : null;

    const rows = [
      `Order: ${orderNumber}`,
      `Customer: ${customer}`,
      `Product: ${product}${quantity ? ` x${quantity}` : ""}`,
      notes ? `Customer notes: ${notes}` : null,
    ].filter((l): l is string => l !== null);

    return {
      subject: `${BRAND} — new order request: ${orderNumber} (${customer})`,
      text: `A customer submitted a new order request via the Customer Portal.\n\n${rows.join("\n")}\n\nNo price has been set yet - review and price it from the Orders page.`,
      html: wrap(`
        <p>A customer submitted a new order request via the Customer Portal:</p>
        <div style="background: #f9fafb; border-radius: 6px; padding: 10px 14px; margin: 12px 0; font-size: 13px; color: #374151;">
          ${[
            `<div><strong>Order:</strong> ${escapeHtml(orderNumber)}</div>`,
            `<div><strong>Customer:</strong> ${escapeHtml(customer)}</div>`,
            `<div><strong>Product:</strong> ${escapeHtml(product)}${quantity ? ` x${escapeHtml(quantity)}` : ""}</div>`,
            notes ? `<div><strong>Customer notes:</strong> ${escapeHtml(notes)}</div>` : "",
          ].join("")}
        </div>
        <p style="color: #6b7280; font-size: 13px;">No price has been set yet - review and price it from the Orders page.</p>
      `),
    };
  }

  if (templateKey === "vendor_assigned_site") {
    const orderNumber = String(data.orderNumber ?? "");
    const customerName = String(data.customerName ?? "");
    const address = data.address ? String(data.address) : null;
    return {
      subject: `${BRAND} — new site assigned: ${orderNumber}`,
      text: `You've been assigned to a site.\n\nOrder: ${orderNumber}\nCustomer: ${customerName}${address ? `\nAddress: ${address}` : ""}`,
      html: wrap(`
        <p>You've been assigned to a new site:</p>
        <p style="font-size: 18px; font-weight: 700; color: #111827; margin: 12px 0 4px;">${orderNumber}</p>
        <p style="color: #6b7280; margin: 0 0 4px;">${customerName}</p>
        ${address ? `<p style="font-size: 14px; color: #374151;">${address}</p>` : ""}
      `),
    };
  }

  if (templateKey === "vendor_invite") {
    const vendorName = String(data.vendorName ?? "");
    const loginUrl = String(data.loginUrl ?? "");
    return {
      subject: `${BRAND} — your vendor portal sign-in`,
      text: `You have been invited to the Zan-F vendor portal for ${vendorName}.\n\nOpen ${loginUrl}\n\nEnter your e-mail address and we will send you a 6-digit sign-in code. No password is needed.`,
      html: wrap(`
        <p>You have been invited to the Zan-F vendor portal for <strong>${escapeHtml(vendorName)}</strong>.</p>
        <p><a href="${escapeHtml(loginUrl)}">Open the vendor portal</a></p>
        <p style="color: #6b7280; font-size: 13px;">Enter your e-mail address and we will send you a 6-digit sign-in code. No password is needed.</p>
      `),
    };
  }

  const vendorMail = renderVendorEmail(templateKey, data);
  if (vendorMail) return vendorMail;

  const label = templateKey.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  const rows = Object.entries(data)
    .map(([key, value]) => `<tr><td style="padding:2px 8px 2px 0;color:#6b7280;">${key}</td><td>${String(value)}</td></tr>`)
    .join("");
  const textRows = Object.entries(data).map(([key, value]) => `${key}: ${value}`).join("\n");
  return {
    subject: `${BRAND} — ${label}`,
    text: `${label}\n\n${textRows}`,
    html: wrap(`<p style="font-weight: 600;">${label}</p><table style="font-size: 14px;">${rows}</table>`),
  };
}
