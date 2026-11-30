// Sends email through Resend (resend.com).
//
// Settings (Vercel environment variables only):
//   RESEND_API_KEY  secret key ("re_…") from the Resend dashboard
//   MAIL_FROM       optional, default "إدارة بطاقاتك <noreply@bitaqatak.ly>"
//                   (the domain must be verified in Resend)
//
// Failed sends are not retried automatically.

export class MailError extends Error {
  constructor(kind, status) {
    super(`mail:${kind}:${status}`);
    this.kind = kind;
    this.status = status;
  }
}

export function mailConfigured() {
  return Boolean(process.env.RESEND_API_KEY);
}

const FROM = () => process.env.MAIL_FROM || "إدارة بطاقاتك <noreply@bitaqatak.ly>";
const BASE = () => (process.env.RESEND_BASE_URL || "https://api.resend.com").replace(/\/+$/, "");

/** @param {{to: string, subject: string, html: string, text: string}} m */
export async function sendMail({ to, subject, html, text }) {
  if (!mailConfigured()) throw new MailError("not-configured", 0);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let res;
  try {
    res = await fetch(`${BASE()}/emails`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from: FROM(), to: [to], subject, html, text }),
      signal: controller.signal,
    });
  } catch {
    throw new MailError("network", 0);
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 401 || res.status === 403) throw new MailError("auth", res.status);
  if (res.status === 422) throw new MailError("invalid", res.status);
  if (res.status === 429) throw new MailError("rate", res.status);
  if (!res.ok) throw new MailError("http", res.status);
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/**
 * Branded code email (Arabic, RTL), same look as the app.
 * @param {{title: string, intro: string, code: string, name?: string, footnote: string}} p
 */
export function codeEmail({ title, intro, code, name, footnote }) {
  const hello = name ? `مرحباً ${esc(name)}،` : "مرحباً،";
  const html = `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only"><title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background:#F5F7FA;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F5F7FA;padding:24px 12px;">
<tr><td align="center">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:16px;border:1px solid #E3E8EF;overflow:hidden;font-family:Tahoma,Arial,sans-serif;">
    <tr><td align="center" bgcolor="#0E2560" style="background-color:#0E2560;background-image:linear-gradient(#0E2560,#0E2560);padding:22px;">
      <img src="https://bitaqatak.ly/logo.png" width="72" height="72" alt="إدارة بطاقاتك" style="display:block;margin:0 auto 8px;border:0;">
      <div style="color:#E1C169;font-size:20px;font-weight:bold;">إدارة بطاقاتك</div>
    </td></tr>
    <tr><td dir="rtl" style="padding:26px 24px 8px;color:#1C2B3A;font-size:15px;line-height:1.9;text-align:right;">
      <div style="font-size:18px;font-weight:bold;margin-bottom:10px;">${esc(title)}</div>
      <div style="margin-bottom:6px;">${hello}</div>
      <div>${esc(intro)}</div>
    </td></tr>
    <tr><td align="center" style="padding:18px 24px;">
      <div style="display:inline-block;background:#EEF2F8;border:1px solid #D5DEEA;border-radius:14px;padding:12px 18px 12px 26px;font-size:30px;font-weight:bold;letter-spacing:8px;white-space:nowrap;color:#0E2560;direction:ltr;font-family:Consolas,Menlo,monospace;">${esc(code)}</div>
      <div style="color:#58667E;font-size:13px;margin-top:10px;">الرمز صالح لمدة 5 دقائق</div>
    </td></tr>
    <tr><td dir="rtl" style="padding:6px 24px 24px;color:#58667E;font-size:13px;line-height:1.8;text-align:right;">
      لا تشارك هذا الرمز مع أي شخص، فريقنا لن يطلبه منك أبداً.<br>${esc(footnote)}
    </td></tr>
    <tr><td align="center" style="background:#F5F7FA;padding:14px;color:#8A94A6;font-size:12px;">
      إدارة بطاقاتك · <a href="https://bitaqatak.ly" style="color:#3B5B82;text-decoration:none;">bitaqatak.ly</a>
    </td></tr>
  </table>
</td></tr></table>
</body></html>`;
  const text = `${title}\n\n${name ? `مرحباً ${name}،` : "مرحباً،"}\n${intro}\n\nالرمز: ${code}\nصالح لمدة 5 دقائق. لا تشاركه مع أحد.\n\n${footnote}\n\nإدارة بطاقاتك — bitaqatak.ly`;
  return { html, text };
}
