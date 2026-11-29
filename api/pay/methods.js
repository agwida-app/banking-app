import { onlyPost, callerUid } from "../_lib/otp.js";
import { listPaymentMethods, ezonepayConfigured, EzonePayError } from "../_lib/ezonepay.js";

// POST /api/pay/methods  (Authorization: Bearer <ID token>)
// Online payment methods to show in the app's "choose a payment method"
// sheet. An empty list means the app shows a single "pay" option and the
// customer picks the method on the payment page.
export default async function handler(req, res) {
  if (!onlyPost(req, res)) return;
  if (!(await callerUid(req))) return res.status(401).json({ error: "سجّل الدخول أولاً" });
  if (!ezonepayConfigured()) return res.status(503).json({ error: "الدفع الإلكتروني غير مفعّل بعد" });
  try {
    const methods = await listPaymentMethods();
    return res.status(200).json({ methods: methods.map(({ id, name, logoUrl }) => ({ id, name, logoUrl })) });
  } catch (e) {
    console.error("ezonepay methods failed:", e instanceof EzonePayError ? `${e.kind}:${e.status}` : "unknown");
    return res.status(200).json({ methods: [] });
  }
}
