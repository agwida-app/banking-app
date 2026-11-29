import admin from "firebase-admin";

// The admin account is identified by uid (same value the app and Firestore
// rules use). Override with the ADMIN_UID env var if it ever changes.
const ADMIN_UID = process.env.ADMIN_UID || "yel5HGeqTfXRUmraIzfZK4XVhrS2";

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n"),
    }),
  });
}

// Only the signed-in admin may call this. The caller proves who they are with
// their Firebase ID token (Authorization: Bearer <token>), which is verified
// server-side. The previous version trusted a shared secret that was also
// shipped inside the public JS bundle (and a hard-coded fallback in the repo),
// so anyone could reset any user's password.
//
// No CORS headers are sent on purpose: the admin panel calls this from the
// same origin, and other websites must not be able to call it from a browser.
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const header = req.headers.authorization || "";
  const idToken = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!idToken) return res.status(401).json({ error: "غير مصرح" });

  let caller;
  try {
    caller = await admin.auth().verifyIdToken(idToken, true);
  } catch {
    return res.status(401).json({ error: "غير مصرح" });
  }
  if (caller.uid !== ADMIN_UID) return res.status(403).json({ error: "غير مصرح" });

  const { email, newPassword } = req.body || {};
  if (typeof email !== "string" || typeof newPassword !== "string" || !email.trim() || email.length > 254) {
    return res.status(400).json({ error: "البريد وكلمة المرور مطلوبان" });
  }
  if (newPassword.length < 8 || newPassword.length > 128) {
    return res.status(400).json({ error: "كلمة المرور يجب أن تكون 8 أحرف على الأقل" });
  }

  try {
    const user = await admin.auth().getUserByEmail(email.trim());
    if (user.uid === ADMIN_UID) {
      return res.status(400).json({ error: "لا يمكن تغيير كلمة مرور المدير من هنا" });
    }
    await admin.auth().updateUser(user.uid, { password: newPassword });
    // Sign the user out of every device that still holds the old password.
    await admin.auth().revokeRefreshTokens(user.uid);
    return res.status(200).json({ success: true, message: "تم تغيير كلمة المرور" });
  } catch (e) {
    if (e.code === "auth/user-not-found") {
      return res.status(404).json({ error: "البريد غير مسجل" });
    }
    console.error("changePassword failed:", e.code || "unknown");
    return res.status(500).json({ error: "تعذّر تنفيذ العملية" });
  }
}
