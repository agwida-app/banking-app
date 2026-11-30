import { admin, db, onlyPost, callerUid, otpDocId, codeHash, sameHash, MAX_ATTEMPTS } from "../_lib/otp.js";

// POST /api/otp/email-verify
//  - verify: { purpose: "verify", code }  + Authorization: Bearer <ID token>
//            → the account's email is marked verified.
//  - reset:  { purpose: "reset", email, code, newPassword }
//            → password changed, old sessions revoked; replies with the email.
export default async function handler(req, res) {
  if (!onlyPost(req, res)) return;
  const { purpose, code, newPassword } = req.body || {};
  if ((purpose !== "verify" && purpose !== "reset") || typeof code !== "string" || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: "أدخل الرمز المكوّن من 6 أرقام" });
  }
  let email;
  let caller = null;
  if (purpose === "verify") {
    caller = await callerUid(req);
    if (!caller) return res.status(401).json({ error: "سجّل الدخول أولاً" });
    const u = await admin.auth().getUser(caller);
    if (!u.email) return res.status(400).json({ error: "لا يوجد بريد لهذا الحساب" });
    email = u.email.toLowerCase();
  } else {
    email = String((req.body || {}).email || "").trim().toLowerCase();
    if (typeof newPassword !== "string" || newPassword.length < 8 || newPassword.length > 128) {
      return res.status(400).json({ error: "كلمة المرور 8 أحرف على الأقل" });
    }
  }

  const ref = db().collection("otpCodes").doc(otpDocId("email:" + email, purpose));
  let result = "bad";
  let uid = null;
  try {
    await db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const d = snap.exists ? snap.data() : null;
      if (!d || !d.hash || !d.expiresAt) { result = "bad"; return; }
      if (Date.now() > d.expiresAt) { result = "expired"; return; }
      if ((d.attempts || 0) >= MAX_ATTEMPTS) { result = "locked"; return; }
      if (purpose === "verify" && d.uid !== caller) { result = "bad"; return; }
      if (!sameHash(d.hash, codeHash(ref.id, code))) {
        tx.update(ref, { attempts: (d.attempts || 0) + 1 });
        result = (d.attempts || 0) + 1 >= MAX_ATTEMPTS ? "locked" : "bad";
        return;
      }
      tx.update(ref, { hash: null, expiresAt: 0 });
      uid = d.uid;
      result = "ok";
    });
  } catch (e) {
    console.error("email otp verify tx failed:", e.code || e.message);
    return res.status(500).json({ error: "تعذّر تنفيذ العملية" });
  }
  if (result === "expired") return res.status(400).json({ error: "انتهت صلاحية الرمز، اطلب رمزاً جديداً" });
  if (result === "locked") return res.status(429).json({ error: "محاولات خاطئة كثيرة، اطلب رمزاً جديداً" });
  if (result !== "ok") return res.status(400).json({ error: "الرمز غير صحيح" });

  try {
    if (purpose === "verify") {
      await admin.auth().updateUser(uid, { emailVerified: true });
      return res.status(200).json({ ok: true });
    }
    // Owning the inbox also proves the email, so mark it verified too.
    await admin.auth().updateUser(uid, { password: newPassword, emailVerified: true });
    await admin.auth().revokeRefreshTokens(uid);
    return res.status(200).json({ ok: true, email });
  } catch (e) {
    console.error("email otp apply failed:", e.code || "unknown");
    return res.status(500).json({ error: "تعذّر تنفيذ العملية" });
  }
}
