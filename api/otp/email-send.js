import crypto from "crypto";
import {
  admin, db, onlyPost, callerUid, clientIp, otpDocId, codeHash, sha, today,
  CODE_TTL_MS, RESEND_GAP_MS, MAX_PER_PHONE_PER_DAY, MAX_PER_IP_PER_DAY, PHONE_ACCOUNT_DOMAIN,
} from "../_lib/otp.js";
import { sendMail, mailConfigured, codeEmail, MailError } from "../_lib/mailer.js";

// POST /api/otp/email-send  { purpose: "verify" | "reset", email? }
//  - verify: the signed-in user's own email (Authorization: Bearer <ID token>)
//  - reset:  forgotten password; the code goes only to an existing account,
//            and the reply is the same either way.
const EMAIL_RE = /^[^@\s]{1,64}@[^@\s]+\.[^@\s]{2,}$/;

export default async function handler(req, res) {
  if (!onlyPost(req, res)) return;
  const { purpose } = req.body || {};
  if (purpose !== "verify" && purpose !== "reset") return res.status(400).json({ error: "طلب غير صالح" });
  if (!mailConfigured()) return res.status(503).json({ error: "خدمة البريد غير مفعّلة بعد", reason: "mail-off" });

  let uid = null;
  let email = null;
  let name = null;
  if (purpose === "verify") {
    uid = await callerUid(req);
    if (!uid) return res.status(401).json({ error: "سجّل الدخول أولاً" });
    const u = await admin.auth().getUser(uid);
    if (!u.email || u.email.endsWith("@" + PHONE_ACCOUNT_DOMAIN)) return res.status(400).json({ error: "لا يوجد بريد لهذا الحساب" });
    if (u.emailVerified) return res.status(409).json({ error: "بريدك مؤكَّد مسبقاً", reason: "already" });
    email = u.email.toLowerCase();
    name = u.displayName || null;
  } else {
    email = String(req.body.email || "").trim().toLowerCase();
    if (!EMAIL_RE.test(email) || email.length > 254 || email.endsWith("@" + PHONE_ACCOUNT_DOMAIN)) {
      return res.status(400).json({ error: "البريد غير صالح" });
    }
    try {
      const u = await admin.auth().getUserByEmail(email);
      uid = u.uid;
      name = u.displayName || null;
    } catch (e) {
      if (e.code !== "auth/user-not-found") return res.status(500).json({ error: "تعذّر تنفيذ العملية" });
    }
  }

  const now = Date.now();
  const day = today();
  const ipRef = db().collection("otpRate").doc(sha("ip:" + clientIp(req)));
  const codeRef = db().collection("otpCodes").doc(otpDocId("email:" + email, purpose));
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");

  let limited = null;
  try {
    await db().runTransaction(async (tx) => {
      const [ipSnap, codeSnap] = await Promise.all([tx.get(ipRef), tx.get(codeRef)]);
      const ip = ipSnap.exists && ipSnap.data().day === day ? ipSnap.data() : { day, count: 0 };
      const prev = codeSnap.exists ? codeSnap.data() : {};
      const sentToday = prev.day === day ? prev.sentToday || 0 : 0;
      if (ip.count >= MAX_PER_IP_PER_DAY) { limited = "ip"; return; }
      if (prev.lastSentAt && now - prev.lastSentAt < RESEND_GAP_MS) { limited = "gap"; return; }
      if (sentToday >= MAX_PER_PHONE_PER_DAY) { limited = "day"; return; }
      tx.set(ipRef, { day, count: ip.count + 1, expireAt: new Date(now + 2 * 86400000) });
      tx.set(codeRef, {
        hash: uid ? codeHash(codeRef.id, code) : null,
        uid,
        purpose,
        channel: "email",
        attempts: 0,
        expiresAt: now + CODE_TTL_MS,
        lastSentAt: now,
        day,
        sentToday: sentToday + 1,
        expireAt: new Date(now + 2 * 86400000),
      });
    });
  } catch (e) {
    console.error("email otp tx failed:", e.code || e.message);
    return res.status(500).json({ error: "تعذّر تنفيذ العملية" });
  }
  if (limited === "gap") return res.status(429).json({ error: "انتظر دقيقة قبل طلب رمز جديد" });
  if (limited) return res.status(429).json({ error: "محاولات كثيرة اليوم، حاول غداً" });

  if (uid) {
    const mail = purpose === "verify"
      ? codeEmail({
          title: "رمز تأكيد بريدك الإلكتروني",
          intro: "شكراً لتسجيلك في إدارة بطاقاتك. اكتب هذا الرمز في التطبيق لتأكيد بريدك الإلكتروني:",
          code, name,
          footnote: "إذا لم تقم بإنشاء حساب، يمكنك تجاهل هذه الرسالة.",
        })
      : codeEmail({
          title: "رمز إعادة تعيين كلمة المرور",
          intro: "وصلنا طلب لإعادة تعيين كلمة مرور حسابك. اكتب هذا الرمز في التطبيق ثم اختر كلمة مرور جديدة:",
          code, name,
          footnote: "إذا لم تطلب ذلك، تجاهل هذه الرسالة وستبقى كلمة مرورك كما هي.",
        });
    try {
      await sendMail({
        to: email,
        subject: purpose === "verify" ? `رمز التأكيد ${code} — إدارة بطاقاتك` : `رمز إعادة التعيين ${code} — إدارة بطاقاتك`,
        ...mail,
      });
    } catch (e) {
      console.error("email send failed:", e instanceof MailError ? `${e.kind}:${e.status}` : "unknown");
      await codeRef.update({ lastSentAt: 0 }).catch(() => {});
      return res.status(502).json({ error: "تعذّر إرسال البريد، حاول بعد قليل" });
    }
  }
  return res.status(200).json({ ok: true, email });
}
