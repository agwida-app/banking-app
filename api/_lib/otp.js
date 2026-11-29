import crypto from "crypto";
import admin from "firebase-admin";

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n"),
    }),
  });
}

export { admin };
export const db = () => admin.firestore();

// ---- Rules -----------------------------------------------------------------
export const CODE_TTL_MS = 5 * 60 * 1000; // a code is valid for 5 minutes
export const MAX_ATTEMPTS = 5; // wrong guesses before the code is void
export const RESEND_GAP_MS = 60 * 1000; // one SMS per number per minute
export const MAX_PER_PHONE_PER_DAY = 5;
export const MAX_PER_IP_PER_DAY = 15;
export const PURPOSES = ["link", "reset", "register"];

// Accounts created with a phone number sign in with phone + password. Firebase
// password sign-in needs an email, so they get a fixed alias address that is
// never written to. The app builds the same alias.
export const PHONE_ACCOUNT_DOMAIN = "phone.bitaqatak.app";
export const phoneAliasEmail = (e164) => `${e164.replace(/^\+/, "")}@${PHONE_ACCOUNT_DOMAIN}`;

// Libyan mobile numbers only (+218 9x xxxxxxx), so the endpoint can't be used
// to send paid SMS to premium-rate numbers abroad.
export function normalizeLibyanPhone(input) {
  if (typeof input !== "string") return null;
  let d = input.replace(/[\s\-()]/g, "");
  if (d.startsWith("00")) d = "+" + d.slice(2);
  if (!d.startsWith("+")) {
    if (d.startsWith("0")) d = d.slice(1);
    d = "+218" + d;
  }
  // 091–094 + 7 digits: the mobile ranges Resala delivers to.
  return /^\+2189[1-4]\d{7}$/.test(d) ? d : null;
}

// ---- Hashing ---------------------------------------------------------------
// Codes are never stored as-is: only an HMAC with a server-only secret.
const secret = () =>
  process.env.OTP_SECRET ||
  crypto.createHash("sha256").update("otp:" + (process.env.FIREBASE_PRIVATE_KEY || "")).digest("hex");

export const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
export const codeHash = (docId, code) => crypto.createHmac("sha256", secret()).update(docId + ":" + code).digest("hex");
export const otpDocId = (phone, purpose) => sha(purpose + ":" + phone);

export function sameHash(a, b) {
  const x = Buffer.from(a || "", "hex");
  const y = Buffer.from(b || "", "hex");
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

export const today = () => new Date().toISOString().slice(0, 10);

export function clientIp(req) {
  const fwd = (req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return fwd || req.headers["x-real-ip"] || req.socket?.remoteAddress || "unknown";
}

// ---- Request helpers ---------------------------------------------------------
export async function callerUid(req) {
  const header = req.headers.authorization || "";
  const idToken = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!idToken) return null;
  try {
    return (await admin.auth().verifyIdToken(idToken, true)).uid;
  } catch {
    return null;
  }
}

export function onlyPost(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ error: "Method not allowed" });
    return false;
  }
  return true;
}
