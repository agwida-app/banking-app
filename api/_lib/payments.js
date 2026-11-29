import { admin, db } from "./otp.js";

// The only thing sold: one year. The price comes from the owner's settings
// (admin panel → config/app), never from the app.
export const ANNUAL = { plan: "1y", planLabel: "سنة", months: 12, price: 99, currency: "LYD" };

/**
 * Current price (discount applied while active). 0 means free: the year is
 * granted without going through the payment gateway.
 * @returns {Promise<{price: number, listPrice: number, discounted: boolean}>}
 */
export async function getPricing() {
  const snap = await db().collection("config").doc("app").get();
  const c = snap.exists ? snap.data() : {};
  const valid = (v) => typeof v === "number" && Number.isFinite(v) && (v === 0 || v >= 1);
  const listPrice = valid(c.price) ? c.price : ANNUAL.price;
  const ends = c.discountEndsAt?.toDate?.();
  const discounted =
    c.discountEnabled === true &&
    valid(c.salePrice) &&
    c.salePrice < listPrice &&
    (!ends || ends > new Date());
  return {
    price: discounted ? c.salePrice : listPrice,
    listPrice,
    discounted,
  };
}
export const ADMIN_UID = process.env.ADMIN_UID || "yel5HGeqTfXRUmraIzfZK4XVhrS2";

function addMonths(date, months) {
  const d = new Date(date.getTime());
  d.setMonth(d.getMonth() + months);
  return d;
}

/**
 * Marks a payment as paid and grants the year, exactly once even if several
 * status checks (or a webhook) arrive together. The year starts when the
 * current access ends (trial or an earlier year), or now if it has lapsed.
 * @returns {Promise<Date>} the new expiry
 */
export async function grantPaidYear(paymentId) {
  const payRef = db().collection("payments").doc(paymentId);
  return db().runTransaction(async (tx) => {
    const pay = await tx.get(payRef);
    if (!pay.exists) throw new Error("payment-missing");
    const p = pay.data();
    const subRef = db().collection("subscriptions").doc("PAY_" + paymentId);
    if (p.status === "paid" && p.expiresAt) return p.expiresAt.toDate();

    const existing = await tx.get(db().collection("subscriptions").where("usedBy", "==", p.uid));
    let start = new Date();
    for (const d of existing.docs) {
      const exp = d.data().expiresAt?.toDate?.();
      if (exp && exp > start) start = exp;
    }
    const expiresAt = addMonths(start, ANNUAL.months);
    const now = admin.firestore.FieldValue.serverTimestamp();
    const amount = typeof p.amount === "number" ? p.amount : ANNUAL.price;
    tx.set(subRef, {
      code: "PAY_" + paymentId,
      plan: ANNUAL.plan,
      planLabel: ANNUAL.planLabel,
      maxClients: 500,
      expiresAt: admin.firestore.Timestamp.fromDate(expiresAt),
      usedBy: p.uid,
      usedAt: now,
      usedByEmail: p.email || "",
      createdBy: p.provider === "free" ? "free" : "ezonepay",
      createdAt: now,
      notes: p.provider === "free" ? "اشتراك مجاني (السعر 0)" : `دفع إلكتروني ${amount} د.ل (Ezone Pay${p.method ? " - " + p.method : ""})`,
      price: amount,
      devices: {},
      paymentId,
    });
    tx.update(payRef, { status: "paid", paidAt: now, expiresAt: admin.firestore.Timestamp.fromDate(expiresAt) });
    return expiresAt;
  });
}
