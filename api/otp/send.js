import {
  admin, db, onlyPost, callerUid, clientIp, normalizeLibyanPhone, otpDocId, codeHash, newCode, sha, today,
  CODE_TTL_MS, RESEND_GAP_MS, MAX_PER_PHONE_PER_DAY, MAX_PER_IP_PER_DAY, PURPOSES,
} from "../_lib/otp.js";
import { sendSms, smsConfigured } from "../_lib/sms.js";

// POST /api/otp/send  { phone, purpose: "link" | "reset" }
//  - link:  confirm the phone of the signed-in user (Authorization: Bearer <Firebase ID token>)
//  - reset: forgotten password; the code goes only to a number already on an account
export default async function handler(req, res) {
  if (!onlyPost(req, res)) return;
  const { phone: rawPhone, purpose } = req.body || {};
  if (!PURPOSES.includes(purpose)) return res.status(400).json({ error: "طلب غير صالح" });
  const phone = normalizeLibyanPhone(rawPhone);
  if (!phone) return res.status(400).json({ error: "أدخل رقم هاتف ليبي صحيح، مثل 0912345678" });
  if (!smsConfigured()) return res.status(503).json({ error: "خدمة الرسائل غير مفعّلة بعد" });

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
  const code = newCode();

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
      tx.set(codeRef, {
        hash: uid ? codeHash(codeRef.id, code) : null,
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
    try {
      await sendSms(phone, `رمز التحقق لتطبيق إدارة بطاقاتك: ${code}\nصالح 5 دقائق. لا تشاركه مع أحد.`);
    } catch (e) {
      console.error("sms send failed:", e.message);
      await codeRef.update({ lastSentAt: 0 }).catch(() => {});
      return res.status(502).json({ error: "تعذّر إرسال الرسالة، حاول بعد قليل" });
    }
  }
  return res.status(200).json({ ok: true, phone });
}
