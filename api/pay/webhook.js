import { db } from "../_lib/otp.js";
import { ANNUAL, grantPaidYear } from "../_lib/payments.js";
import { getPaymentState, verifyWebhookSignature } from "../_lib/ezonepay.js";

// POST /api/pay/webhook — Ezone Pay "Paid" notification (event 2).
//
// The notification is only a hint to re-check: nothing is granted unless the
// Ezone Pay API itself confirms the link was paid in full, so a forged or
// replayed call can't activate anything. The X-Signature (base64
// HMAC-SHA256 of the body with EZONEPAY_WEBHOOK_SECRET) is verified and
// logged as an extra check; Vercel parses the body before this runs, so the
// exact original bytes may not be available to verify against.

function bodyText(req) {
  if (typeof req.body === "string") return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString("utf8");
  if (req.body && typeof req.body === "object") return JSON.stringify(req.body);
  return "";
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const raw = bodyText(req);
  const signed = await verifyWebhookSignature(raw, req.headers["x-signature"]);
  if (!signed) console.warn("ezonepay webhook: signature not verified (re-checking with the API anyway)");
  let payload;
  try {
    payload = typeof req.body === "object" && req.body && !Buffer.isBuffer(req.body) ? req.body : JSON.parse(raw);
  } catch {
    return res.status(400).json({ error: "bad json" });
  }
  const event = Number(payload.event ?? payload.Event);
  const ref = String(payload.orderReference ?? payload.OrderReference ?? "");
  if (event !== 2 || !/^[A-Za-z0-9]{10,40}$/.test(ref)) return res.status(200).json({ ok: true, ignored: true });

  try {
    const snap = await db().collection("payments").doc(ref).get();
    if (!snap.exists) return res.status(200).json({ ok: true, ignored: true });
    const p = snap.data();
    if (p.status !== "paid") {
      const state = await getPaymentState(p.linkId, typeof p.amount === "number" ? p.amount : ANNUAL.price);
      if (state.state === "paid") await grantPaidYear(ref);
    }
    return res.status(200).json({ ok: true });
  } catch (e) {
    console.error("ezonepay webhook failed:", e.message);
    // Non-2xx so Ezone Pay retries later.
    return res.status(500).json({ error: "retry" });
  }
}
