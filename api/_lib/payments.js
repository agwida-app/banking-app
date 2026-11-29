import { admin, db } from "./otp.js";

// The only thing sold: one year. The price is decided here, never by the app.
export const ANNUAL = { plan: "1y", planLabel: "سنة", months: 12, price: 99, currency: "LYD" };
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
    tx.set(subRef, {
      code: "PAY_" + paymentId,
      plan: ANNUAL.plan,
      planLabel: ANNUAL.planLabel,
      maxClients: 500,
      expiresAt: admin.firestore.Timestamp.fromDate(expiresAt),
      usedBy: p.uid,
      usedAt: now,
      usedByEmail: p.email || "",
      createdBy: "ezonepay",
      createdAt: now,
      notes: `دفع إلكتروني ${ANNUAL.price} د.ل (Ezone Pay)`,
      devices: {},
      paymentId,
    });
    tx.update(payRef, { status: "paid", paidAt: now, expiresAt: admin.firestore.Timestamp.fromDate(expiresAt) });
    return expiresAt;
  });
}
