// Sends one SMS through the Libyan provider (Resala).
//
// Configuration lives only in Vercel environment variables, never in the app:
//   RESALA_API_URL   endpoint that sends a message
//   RESALA_API_KEY   secret key from the Resala dashboard
//   RESALA_SENDER    approved sender name (Sender ID)
//
// NOTE: the request shape below is a placeholder until Resala's API
// documentation is available; only this function needs to change then.
export function smsConfigured() {
  return Boolean(process.env.RESALA_API_URL && process.env.RESALA_API_KEY);
}

export async function sendSms(phone, text) {
  if (!smsConfigured()) throw new Error("sms-not-configured");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(process.env.RESALA_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.RESALA_API_KEY}`,
      },
      body: JSON.stringify({
        to: phone,
        sender: process.env.RESALA_SENDER || "",
        message: text,
      }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`sms-http-${res.status}`);
  } finally {
    clearTimeout(timer);
  }
}
