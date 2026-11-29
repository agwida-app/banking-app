import { admin, db, onlyPost, clientIp, normalizeLibyanPhone, sha, today } from "../_lib/otp.js";

// POST /api/auth/phone-login  { phone, password }
// Sign-in with phone + password for accounts whose sign-in email is a real
// address (a phone linked to an email account, or a phone account that later
// linked an email). The password is checked by Firebase itself; on success
// a one-time custom token is returned for signInWithCustomToken. The reply
// is the same for unknown numbers and wrong passwords.
const API_KEY = process.env.FIREBASE_WEB_API_KEY || "AIzaSyCejK9lGAsHuvg-j3uLqStqAR3QBRe2t5k";
const MAX_FAILS_PER_PHONE_PER_DAY = 10;
const MAX_PER_IP_PER_DAY = 40;
const WRONG = "رقم الهاتف أو كلمة المرور غير صحيحة";

export default async function handler(req, res) {
  if (!onlyPost(req, res)) return;
  const { phone: rawPhone, password } = req.body || {};
  const phone = normalizeLibyanPhone(rawPhone);
  if (!phone || typeof password !== "string" || !password || password.length > 128) {
    return res.status(400).json({ error: WRONG });
  }

  const day = today();
  const ipRef = db().collection("otpRate").doc(sha("login-ip:" + clientIp(req)));
  const phoneRef = db().collection("otpRate").doc(sha("login-phone:" + phone));
  let limited = false;
  await db().runTransaction(async (tx) => {
    const [ip, ph] = await Promise.all([tx.get(ipRef), tx.get(phoneRef)]);
    const ipCount = ip.exists && ip.data().day === day ? ip.data().count : 0;
    const fails = ph.exists && ph.data().day === day ? ph.data().fails : 0;
    if (ipCount >= MAX_PER_IP_PER_DAY || fails >= MAX_FAILS_PER_PHONE_PER_DAY) { limited = true; return; }
    tx.set(ipRef, { day, count: ipCount + 1, expireAt: new Date(Date.now() + 2 * 86400000) });
  });
  if (limited) return res.status(429).json({ error: "محاولات كثيرة، حاول لاحقاً أو استعد كلمة المرور" });

  const fail = async () => {
    await db().runTransaction(async (tx) => {
      const ph = await tx.get(phoneRef);
      const fails = ph.exists && ph.data().day === day ? ph.data().fails : 0;
      tx.set(phoneRef, { day, fails: fails + 1, expireAt: new Date(Date.now() + 2 * 86400000) });
    }).catch(() => {});
    return res.status(401).json({ error: WRONG });
  };

  let user;
  try {
    user = await admin.auth().getUserByPhoneNumber(phone);
  } catch {
    return fail();
  }
  if (!user.email || user.disabled) return fail();

  let ok = false;
  try {
    // (FIREBASE_AUTH_EMULATOR_HOST is only set in local tests.)
    const emu = process.env.FIREBASE_AUTH_EMULATOR_HOST;
    const base = emu ? `http://${emu}/identitytoolkit.googleapis.com` : "https://identitytoolkit.googleapis.com";
    const r = await fetch(`${base}/v1/accounts:signInWithPassword?key=${API_KEY}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: user.email, password, returnSecureToken: false }),
    });
    ok = r.ok;
    if (!r.ok && r.status !== 400) console.error("phone-login identitytoolkit status", r.status);
  } catch {
    return res.status(502).json({ error: "تعذّر تسجيل الدخول، حاول بعد قليل" });
  }
  if (!ok) return fail();

  const token = await admin.auth().createCustomToken(user.uid);
  return res.status(200).json({ token });
}
