import {
  admin, db, onlyPost, callerUid, clientIp, normalizeLibyanPhone, otpDocId, codeHash, sha, today,
  CODE_TTL_MS, RESEND_GAP_MS, MAX_PER_PHONE_PER_DAY, MAX_PER_IP_PER_DAY, PURPOSES,
} from "../_lib/otp.js";
import { sendPin, resalaConfigured, ResalaError } from "../_lib/resala.js";

// POST /api/otp/send  { phone, purpose: "link" | "reset" }
//  - link:  confirm the phone of the signed-in user (Authorization: Bearer <Firebase ID token>)
//  - reset: forgotten password; the code goes only to a number already on an account
//  - register: new account with a phone number; the number must be unused
export default async function handler(req, res) {
  if (!onlyPost(req, res)) return;
  const { phone: rawPhone, purpose } = req.body || {};
  if (!PURPOSES.includes(purpose)) return res.status(400).json({ error: "طلب غير صالح" });
  const phone = normalizeLibyanPhone(rawPhone);
  if (!phone) return res.status(400).json({ error: "أدخل رقم هاتف ليبي صحيح، مثل 0912345678" });
  if (!resalaConfigured()) return res.status(503).json({ error: "خدمة الرسائل غير مفعّلة بعد" });

  // Who the code is for.
  let uid = null;
  if (purpose === "link") {
    uid = await callerUid(req);
    if (!uid) return res.status(401).json({ error: "سجّل الدخول أولاً" });
    try {
      const owner = await admin.auth().getUserByPhoneNumber(phone);
      if (owner.uid !== uid) return res.status(409).json({ error: "هذا الرقم مرتبط بحساب آخر" });
      return res.status(409).json({ error: "هذا الرقم مؤكَّد في حسابك مسبقاً" });
    } catch (e) {
      if (e.code !== "auth/user-not-found") return res.status(500).json({ error: "تعذّر تنفيذ العملية" });
    }
  } else if (purpose === "register") {
    try {
      await admin.auth().getUserByPhoneNumber(phone);
      return res.status(409).json({ error: "هذا الرقم مسجّل مسبقاً، سجّل الدخول به" });
    } catch (e) {
      if (e.code !== "auth/user-not-found") return res.status(500).json({ error: "تعذّر تنفيذ العملية" });
    }
    // No account yet: the code is bound to the number itself.
    uid = "register:" + phone;
  } else {
    try {
      uid = (await admin.auth().getUserByPhoneNumber(phone)).uid;
    } catch (e) {
      if (e.code !== "auth/user-not-found") return res.status(500).json({ error: "تعذّر تنفيذ العملية" });
    }
  }

  const now = Date.now();
  const day = today();
  const ipRef = db().collection("otpRate").doc(sha("ip:" + clientIp(req)));
  const codeRef = db().collection("otpCodes").doc(otpDocId(phone, purpose));

  // Rate limits and the new code are written together, so two quick requests
  // can't both slip through.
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
      // The code itself comes from Resala after this; until then the
      // entry only reserves the send (and can't be verified).
      tx.set(codeRef, {
        hash: null,
        uid,
        purpose,
        attempts: 0,
        expiresAt: now + CODE_TTL_MS,
        lastSentAt: now,
        day,
        sentToday: sentToday + 1,
        expireAt: new Date(now + 2 * 86400000),
      });
    });
  } catch (e) {
    console.error("otp send tx failed:", e.code || e.message);
    return res.status(500).json({ error: "تعذّر تنفيذ العملية" });
  }
  if (limited === "gap") return res.status(429).json({ error: "انتظر دقيقة قبل طلب رمز جديد" });
  if (limited) return res.status(429).json({ error: "محاولات كثيرة اليوم، حاول غداً" });

  // For "reset" the reply is the same whether or not the number has an
  // account (so this can't be used to discover who is registered), and no
  // SMS is paid for when it doesn't.
  if (uid) {
    let pin;
    try {
      // Resala generates and sends the code; we keep only its hash.
      // Never retried automatically: the SMS may already have gone out.
      pin = await sendPin(phone, { serviceName: "إدارة بطاقاتك", len: 6 });
    } catch (e) {
      const type = e instanceof ResalaError ? e.type : "Unknown";
      console.error("resala sendPin failed:", type, e.status || "");
      // Free the one-minute slot only when Resala refused the request, so
      // the user can try again; a network error may still have delivered.
      if (e instanceof ResalaError && e.status >= 400) await codeRef.update({ lastSentAt: 0 }).catch(() => {});
      if (type === "InputValidation") return res.status(400).json({ error: "رقم الهاتف غير صحيح" });
      if (e instanceof ResalaError && e.isAccountProblem) return res.status(503).json({ error: "خدمة الرسائل غير متاحة حالياً، حاول لاحقاً" });
      return res.status(502).json({ error: "تعذّر إرسال الرسالة، حاول بعد قليل" });
    }
    if (!pin || typeof pin.pin !== "string" || !/^\d{6}$/.test(pin.pin)) {
      console.error("resala sendPin: unexpected pin format");
      return res.status(502).json({ error: "تعذّر إرسال الرسالة، حاول بعد قليل" });
    }
    await codeRef.update({ hash: codeHash(codeRef.id, pin.pin), expiresAt: Date.now() + CODE_TTL_MS });
  }
  return res.status(200).json({ ok: true, phone });
}
