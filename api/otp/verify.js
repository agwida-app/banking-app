import { admin, db, onlyPost, callerUid, normalizeLibyanPhone, otpDocId, codeHash, sameHash, phoneAliasEmail, MAX_ATTEMPTS, PURPOSES } from "../_lib/otp.js";

// POST /api/otp/verify
//  - link:  { phone, purpose: "link", code }  + Authorization: Bearer <ID token>
//           → the number is saved on the signed-in account.
//  - reset: { phone, purpose: "reset", code, newPassword }
//           → the account's password is changed; replies with its email so
//             the app can sign in with the new password.
//  - register: { phone, purpose: "register", code, name, password }
//           → creates the account (phone confirmed) and replies with the
//             sign-in email alias so the app signs in with the password.
export default async function handler(req, res) {
  if (!onlyPost(req, res)) return;
  const { phone: rawPhone, purpose, code, newPassword } = req.body || {};
  const phone = normalizeLibyanPhone(rawPhone);
  if (!phone || !PURPOSES.includes(purpose) || typeof code !== "string" || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: "أدخل الرمز المكوّن من 6 أرقام" });
  }
  const { name, password } = req.body || {};
  if (purpose === "reset" && (typeof newPassword !== "string" || newPassword.length < 8 || newPassword.length > 128)) {
    return res.status(400).json({ error: "كلمة المرور 8 أحرف على الأقل" });
  }
  if (purpose === "register") {
    if (typeof password !== "string" || password.length < 8 || password.length > 128) {
      return res.status(400).json({ error: "كلمة المرور 8 أحرف على الأقل" });
    }
    if (typeof name !== "string" || !name.trim() || name.trim().length > 80) {
      return res.status(400).json({ error: "أدخل اسمك" });
    }
  }
  const caller = purpose === "link" ? await callerUid(req) : null;
  if (purpose === "link" && !caller) return res.status(401).json({ error: "سجّل الدخول أولاً" });

  const ref = db().collection("otpCodes").doc(otpDocId(phone, purpose));
  let result = "bad";
  let uid = null;
  try {
    await db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const d = snap.exists ? snap.data() : null;
      if (!d || !d.hash || !d.expiresAt) { result = "bad"; return; }
      if (Date.now() > d.expiresAt) { result = "expired"; return; }
      if ((d.attempts || 0) >= MAX_ATTEMPTS) { result = "locked"; return; }
      if (purpose === "link" && d.uid !== caller) { result = "bad"; return; }
      if (!sameHash(d.hash, codeHash(ref.id, code))) {
        tx.update(ref, { attempts: (d.attempts || 0) + 1 });
        result = (d.attempts || 0) + 1 >= MAX_ATTEMPTS ? "locked" : "bad";
        return;
      }
      // Correct: the code can't be used again.
      tx.update(ref, { hash: null, expiresAt: 0 });
      uid = d.uid;
      result = "ok";
    });
  } catch (e) {
    console.error("otp verify tx failed:", e.code || e.message);
    return res.status(500).json({ error: "تعذّر تنفيذ العملية" });
  }

  if (result === "expired") return res.status(400).json({ error: "انتهت صلاحية الرمز، اطلب رمزاً جديداً" });
  if (result === "locked") return res.status(429).json({ error: "محاولات خاطئة كثيرة، اطلب رمزاً جديداً" });
  if (result !== "ok") return res.status(400).json({ error: "الرمز غير صحيح" });

  try {
    if (purpose === "link") {
      await admin.auth().updateUser(uid, { phoneNumber: phone });
      return res.status(200).json({ ok: true });
    }
    if (purpose === "register") {
      const email = phoneAliasEmail(phone);
      await admin.auth().createUser({
        email,
        emailVerified: true,
        password,
        phoneNumber: phone,
        displayName: name.trim(),
      });
      return res.status(200).json({ ok: true, email });
    }
    await admin.auth().updateUser(uid, { password: newPassword });
    // Every device still using the old password is signed out.
    await admin.auth().revokeRefreshTokens(uid);
    const user = await admin.auth().getUser(uid);
    return res.status(200).json({ ok: true, email: user.email || null });
  } catch (e) {
    if (e.code === "auth/phone-number-already-exists" || e.code === "auth/email-already-exists") {
      return res.status(409).json({ error: "هذا الرقم مسجّل مسبقاً، سجّل الدخول به" });
    }
    console.error("otp verify apply failed:", e.code || "unknown");
    return res.status(500).json({ error: "تعذّر تنفيذ العملية" });
  }
}
