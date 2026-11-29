// Client for the Ezone Pay gateway (Libyan local payment methods).
//
// Settings (Vercel environment variables only):
//   EZONEPAY_API_KEY   secret key from the Ezone Pay dashboard
//                      (needs "Create Payment Link" + "View Payment Links")
//   EZONEPAY_BASE_URL  https://test.ezonepay.ly (testing) or
//                      https://api.ezonepay.ly (live); defaults to testing
//
// NOTE: endpoint paths and field names below are placeholders until the
// official Ezone Pay API documentation is available. Only this file needs to
// change then; the rest of the payment flow doesn't depend on it.

/** @typedef {"paid"|"pending"|"failed"|"expired"} PaymentState */

export class EzonePayError extends Error {
  constructor(kind, status) {
    super(`ezonepay:${kind}:${status}`);
    this.kind = kind;
    this.status = status;
  }
}

export function ezonepayConfigured() {
  return Boolean(process.env.EZONEPAY_API_KEY);
}

const baseUrl = () => (process.env.EZONEPAY_BASE_URL || "https://test.ezonepay.ly").replace(/\/+$/, "");

async function request(method, path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let res;
  try {
    res = await fetch(baseUrl() + path, {
      method,
      headers: {
        Authorization: `Bearer ${process.env.EZONEPAY_API_KEY}`,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch {
    throw new EzonePayError("network", 0);
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) throw new EzonePayError(res.status === 401 || res.status === 403 ? "auth" : "http", res.status);
  return data;
}

/**
 * Creates a payment link for one purchase.
 * @param {{amount: number, reference: string, description: string}} p
 * @returns {Promise<{id: string, url: string}>}
 */
export async function createPaymentLink({ amount, reference, description }) {
  const data = await request("POST", "/api/payment-links", { amount, reference, description });
  const id = data?.id ?? data?.data?.id;
  const url = data?.url ?? data?.payment_url ?? data?.data?.url;
  if (!id || !url) throw new EzonePayError("shape", 200);
  return { id: String(id), url: String(url) };
}

/**
 * Current state of a payment link.
 * @param {string} id
 * @returns {Promise<{state: PaymentState, paidAmount: number|null}>}
 */
export async function getPaymentState(id) {
  const data = await request("GET", `/api/payment-links/${encodeURIComponent(id)}`);
  const raw = String(data?.status ?? data?.data?.status ?? "").toLowerCase();
  const amount = Number(data?.paid_amount ?? data?.amount ?? data?.data?.amount);
  /** @type {PaymentState} */
  const state = ["paid", "completed", "success", "succeeded"].includes(raw)
    ? "paid"
    : ["expired"].includes(raw)
      ? "expired"
      : ["failed", "cancelled", "canceled", "rejected"].includes(raw)
        ? "failed"
        : "pending";
  return { state, paidAmount: Number.isFinite(amount) ? amount : null };
}
