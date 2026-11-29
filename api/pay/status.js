import { db, onlyPost, callerUid } from "../_lib/otp.js";
import { ANNUAL, grantPaidYear } from "../_lib/payments.js";
import { getPaymentState, EzonePayError } from "../_lib/ezonepay.js";

// POST /api/pay/status  { paymentId }  (Authorization: Bearer <ID token>)
// Asks Ezone Pay whether the payment went through; when it did, the year is
// added to the account immediately (the app's subscription listener then
// opens the app by itself).
export default async function handler(req, res) {
  if (!onlyPost(req, res)) return;
  const uid = await callerUid(req);
  if (!uid) return res.status(401).json({ error: "سجّل الدخول أولاً" });
  const { paymentId } = req.body || {};
  if (typeof paymentId !== "string" || !/^[A-Za-z0-9]{10,40}$/.test(paymentId)) {
    return res.status(400).json({ error: "طلب غير صالح" });
  }

  const snap = await db().collection("payments").doc(paymentId).get();
  if (!snap.exists || snap.data().uid !== uid) return res.status(404).json({ error: "عملية الدفع غير موجودة" });
  const p = snap.data();
  if (p.status === "paid") return res.status(200).json({ status: "paid", expiresAt: p.expiresAt?.toDate?.().toISOString() });
  if (p.status === "failed" || p.status === "expired") return res.status(200).json({ status: p.status });

  let state;
  try {
    state = await getPaymentState(p.linkId);
  } catch (e) {
    console.error("ezonepay status failed:", e instanceof EzonePayError ? `${e.kind}:${e.status}` : "unknown");
    return res.status(200).json({ status: "pending" });
  }

  if (state.state === "paid") {
    // Never accept less than the price (e.g. an edited link).
    if (state.paidAmount !== null && state.paidAmount < ANNUAL.price) {
      await snap.ref.update({ status: "underpaid", paidAmount: state.paidAmount });
      console.error("ezonepay underpaid", paymentId);
      return res.status(200).json({ status: "failed" });
    }
    const expiresAt = await grantPaidYear(paymentId);
    return res.status(200).json({ status: "paid", expiresAt: expiresAt.toISOString() });
  }
  if (state.state === "failed" || state.state === "expired") {
    await snap.ref.update({ status: state.state });
  }
  return res.status(200).json({ status: state.state });
}
