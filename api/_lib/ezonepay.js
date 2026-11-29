// Client for the Ezone Pay gateway (Libyan local payment methods).
//
// Settings (Vercel environment variables only — never in the app or repo):
//   EZONEPAY_API_KEY         "epk_<prefix>.<secret>", scopes:
//                            payment.link.create + payment.link.view
//   EZONEPAY_BASE_URL        https://test.ezonepay.ly (testing, default) or the
//                            live address Ezone Pay gives you
//   EZONEPAY_WEBHOOK_SECRET  optional: SecretKey returned by /Webhook/subscribe
//
// The key goes in the X-API-Key header (never together with a Bearer token).

/** @typedef {"paid"|"pending"|"expired"} PaymentState */

export class EzonePayError extends Error {
  /** @param {"network"|"auth"|"scope"|"http"|"shape"} kind */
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
  const timer = setTimeout(() => controller.abort(), 20000);
  let res;
  try {
    res = await fetch(baseUrl() + path, {
      method,
      headers: {
        "X-API-Key": process.env.EZONEPAY_API_KEY,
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
  if (res.status === 401) throw new EzonePayError("auth", 401);
  if (res.status === 403) throw new EzonePayError("scope", 403);
  if (!res.ok) throw new EzonePayError("http", res.status);
  return data;
}

// ASP.NET may answer in PascalCase or camelCase, and sometimes wrapped in
// { data: … }; read a field whichever way it comes.
function unwrap(d) {
  if (d && typeof d === "object" && !Array.isArray(d)) {
    for (const k of ["data", "Data", "result", "Result"]) {
      if (d[k] && typeof d[k] === "object") return d[k];
    }
  }
  return d || {};
}
function pick(obj, name) {
  if (!obj) return undefined;
  if (obj[name] !== undefined) return obj[name];
  const camel = name[0].toLowerCase() + name.slice(1);
  return obj[camel];
}

/**
 * Creates a payment link for one purchase.
 * @param {{amount: number, orderReference: string, title: string, note?: string, expiresAt?: Date, redirectUrl?: string}} p
 * @returns {Promise<{id: string, url: string}>}
 */
export async function createPaymentLink({ amount, orderReference, title, note, expiresAt, redirectUrl }) {
  const body = {
    Title: title,
    OrderReference: orderReference,
    IsUniqueOrderReference: true,
    InternalReference: orderReference,
    Amount: amount,
    Currency: 1, // LYD
    Note: note,
    ExpiresAt: expiresAt ? expiresAt.toISOString() : undefined,
    RedirectUrl: redirectUrl,
  };
  const d = unwrap(await request("POST", "/payment-link/new", body));
  const id = pick(d, "Id");
  const url = pick(d, "Link");
  if (id === undefined || id === null || !url) throw new EzonePayError("shape", 200);
  return { id: String(id), url: String(url) };
}

/**
 * Whether a payment link has been paid in full.
 * @param {string} id
 * @param {number} price
 * @returns {Promise<{state: PaymentState, paidAmount: number}>}
 */
export async function getPaymentState(id, price) {
  const d = unwrap(await request("GET", `/payment-link/${encodeURIComponent(id)}`));
  const paid = Number(pick(d, "TotalAmountPaid") ?? 0) || 0;
  if (paid >= price) return { state: "paid", paidAmount: paid };
  const exp = Date.parse(String(pick(d, "ExpiresAt") ?? ""));
  const enabled = pick(d, "IsEnabled");
  if ((Number.isFinite(exp) && exp < Date.now()) || enabled === false) return { state: "expired", paidAmount: paid };
  return { state: "pending", paidAmount: paid };
}

/**
 * Checks the X-Signature of a webhook: base64(HMAC-SHA256(rawBody, secret)).
 * @param {string} rawBody exactly as received
 */
export async function verifyWebhookSignature(rawBody, signature) {
  const secret = process.env.EZONEPAY_WEBHOOK_SECRET;
  if (!secret || !signature) return false;
  const { createHmac, timingSafeEqual } = await import("crypto");
  const expected = createHmac("sha256", secret).update(rawBody).digest("base64");
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature).trim());
  return a.length === b.length && timingSafeEqual(a, b);
}
