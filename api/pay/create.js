import { admin, db, onlyPost, callerUid } from "../_lib/otp.js";
import { ANNUAL, ADMIN_UID, getPricing, grantPaidYear } from "../_lib/payments.js";
import { createPaymentLink, listPaymentMethods, ezonepayConfigured, EzonePayError } from "../_lib/ezonepay.js";

// POST /api/pay/create  (Authorization: Bearer <Firebase ID token>)
// Body: { methodId? }  — the payment method picked in the app (optional).
// Starts a payment for one year and returns the Ezone Pay page to open.
export default async function handler(req, res) {
  if (!onlyPost(req, res)) return;
  const uid = await callerUid(req);
  if (!uid) return res.status(401).json({ error: "سجّل الدخول أولاً" });
  if (uid === ADMIN_UID) return res.status(400).json({ error: "حساب المدير لا يحتاج اشتراكاً" });
  const pricing = await getPricing();

  // Free (price set to 0 by the owner): grant the year straight away, but
  // not again while the account already has more than a month left.
  if (pricing.price === 0) {
    const subs = await db().collection("subscriptions").where("usedBy", "==", uid).get();
    const monthAhead = Date.now() + 30 * 86400000;
    const until = subs.docs.map((d) => d.data().expiresAt?.toMillis?.() || 0).reduce((a, b) => Math.max(a, b), 0);
    if (until > monthAhead) return res.status(409).json({ error: "اشتراكك فعّال بالفعل" });
    const user = await admin.auth().getUser(uid);
    const ref = db().collection("payments").doc();
    await ref.set({
      uid,
      email: user.email || "",
      provider: "free",
      amount: 0,
      listPrice: pricing.listPrice,
      discounted: pricing.discounted,
      currency: ANNUAL.currency,
      plan: ANNUAL.plan,
      status: "pending",
      createdAt: admin.firestore.Timestamp.now(),
    });
    const expiresAt = await grantPaidYear(ref.id);
    return res.status(200).json({ paymentId: ref.id, free: true, status: "paid", amount: 0, expiresAt: expiresAt.toISOString() });
  }

  if (!ezonepayConfigured()) return res.status(503).json({ error: "الدفع الإلكتروني غير متاح حالياً، حاول لاحقاً" });

  // At most 5 payment attempts per hour per account.
  // (Filtered here rather than in the query, which would need an index.)
  const mine = await db().collection("payments").where("uid", "==", uid).get();
  const hourAgo = Date.now() - 3600000;
  const recent = mine.docs.filter((d) => (d.data().createdAt?.toMillis?.() || 0) > hourAgo).length;
  if (recent >= 5) return res.status(429).json({ error: "محاولات كثيرة، حاول بعد قليل" });

  // Offer only the picked method on the payment page (all others excluded).
  let excludedMethods;
  let methodName = null;
  const methodId = Number((req.body || {}).methodId);
  if (Number.isInteger(methodId) && methodId > 0) {
    try {
      const methods = await listPaymentMethods();
      const picked = methods.find((m) => m.id === methodId);
      if (!picked) return res.status(400).json({ error: "وسيلة الدفع غير متاحة" });
      methodName = picked.name;
      excludedMethods = methods.filter((m) => m.id !== methodId).map((m) => m.id);
    } catch {
      excludedMethods = undefined; // fall back to the full payment page
    }
  }

  const user = await admin.auth().getUser(uid);
  const ref = db().collection("payments").doc();
  let link;
  try {
    link = await createPaymentLink({
      amount: pricing.price,
      orderReference: ref.id,
      title: "اشتراك سنوي - إدارة بطاقاتك",
      note: user.email || uid,
      // A fresh link per attempt, valid for an hour.
      expiresAt: new Date(Date.now() + 3600000),
      redirectUrl: `https://${req.headers.host || "banking-app-pink-six.vercel.app"}/paid.html`,
      excludedMethods,
    });
  } catch (e) {
    console.error("ezonepay create failed:", e instanceof EzonePayError ? `${e.kind}:${e.status}` : "unknown");
    return res.status(502).json({ error: "تعذّر بدء الدفع، حاول بعد قليل" });
  }
  await ref.set({
    uid,
    email: user.email || "",
    provider: "ezonepay",
    linkId: link.id,
    url: link.url,
    amount: pricing.price,
    listPrice: pricing.listPrice,
    discounted: pricing.discounted,
    currency: ANNUAL.currency,
    plan: ANNUAL.plan,
    method: methodName,
    status: "pending",
    createdAt: admin.firestore.Timestamp.now(),
  });
  return res.status(200).json({ paymentId: ref.id, url: link.url, amount: pricing.price });
}
