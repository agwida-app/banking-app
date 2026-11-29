// Minimal client for the Resala SMS/OTP API (Libyan SMS provider).
//
// Settings (Vercel environment variables only — never in the app or repo):
//   RESALA_API_KEY   required, starts with "rsl_"
//   RESALA_SENDER    optional, registered sender name (exact, case-sensitive)
//   RESALA_BASE_URL  optional, defaults to https://dev.resala.ly/api/v1
//   RESALA_TEST      optional, "1" sends in test mode (nothing delivered/charged)
//
// Failed sends are never retried automatically: the message may already
// have gone out.

/**
 * @typedef {"AccountExpired"|"InsufficientCredit"|"BadRequest"|"Unauthorized"|"TokenExpired"|"Forbidden"|"NotFound"|"InputValidation"|"Network"|"Unknown"} ResalaErrorType
 *
 * @typedef {Object} ResalaPin
 * @property {string} id
 * @property {string} pin
 * @property {string} code         country code, e.g. "218"
 * @property {string} region       e.g. "LY"
 * @property {string} number       national number, e.g. "910001234"
 * @property {string} content      the text that was sent
 * @property {number} hit_count
 * @property {string} created_at
 * @property {string} updated_at
 * @property {string} sender_name  sender name actually used
 *
 * @typedef {Object} ResalaTemplateRecord
 * @property {string} phone
 * @property {string} [scheduled_at]
 * (plus "$1", "$2", … template variables)
 *
 * @typedef {Object} ResalaTemplateResult
 * @property {boolean} is_prod
 * @property {number} total_messages
 * @property {number} total_free_messages
 * @property {number} total_sent_free_messages
 * @property {number} total_cost
 * @property {number} succeeded
 * @property {number} failed
 * @property {string[]} failed_numbers
 * @property {string[]} invalid_numbers
 * @property {{libyana?: string, almadar?: string, international?: string}} sender_names
 * @property {{id: string, version_number: number, body: string, status: string}} sms_template_version
 *
 * @typedef {Object} ResalaSentItem
 * @property {string} id
 * @property {string} code
 * @property {string} region
 * @property {string} number
 * @property {string} content
 * @property {string} source
 * @property {string} status
 * @property {number} pages
 * @property {string} env
 * @property {string} created_at
 * @property {string} updated_at
 *
 * @typedef {Object} ResalaSentPage
 * @property {ResalaSentItem[]} data
 * @property {{total: number, per_page: number, current_page: number, last_page: number}} meta
 */

const KNOWN_TYPES = new Set([
  "AccountExpired", "InsufficientCredit", "BadRequest", "Unauthorized",
  "TokenExpired", "Forbidden", "NotFound", "InputValidation",
]);

export class ResalaError extends Error {
  /**
   * @param {ResalaErrorType} type
   * @param {number} status
   * @param {Record<string, string[]|string>} [errors] per-field messages (InputValidation)
   */
  constructor(type, status, errors) {
    super(`resala:${type}:${status}`);
    this.type = type;
    this.status = status;
    this.errors = errors || {};
  }

  /** Problems with our Resala account or key, not with the user's request. */
  get isAccountProblem() {
    return ["AccountExpired", "InsufficientCredit", "Unauthorized", "TokenExpired", "Forbidden"].includes(this.type);
  }
}

export function resalaConfigured() {
  return Boolean(process.env.RESALA_API_KEY);
}

const baseUrl = () => (process.env.RESALA_BASE_URL || "https://dev.resala.ly/api/v1").replace(/\/+$/, "");

/** "+218910001234" / "0910001234" → "218910001234" (format Resala expects). */
export function toResalaPhone(phone) {
  let d = String(phone).replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("218")) return d;
  return "218" + d.replace(/^0/, "");
}

/** Libyan mobiles Resala accepts: 091–094 + 7 digits. */
export function isResalaPhone(phone) {
  return /^2189[1-4]\d{7}$/.test(toResalaPhone(phone));
}

function withQuery(path, params) {
  const url = new URL(baseUrl() + path);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  if (process.env.RESALA_TEST === "1" && !url.searchParams.has("test")) url.searchParams.set("test", "true");
  return url;
}

async function request(method, url, body) {
  const key = process.env.RESALA_API_KEY;
  if (!key) throw new ResalaError("Unauthorized", 0);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch {
    throw new ResalaError("Network", 0);
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (res.ok) return data;
  // Branch on the machine-readable "type", never on the localized message.
  const type = data && KNOWN_TYPES.has(data.type) ? data.type : "Unknown";
  throw new ResalaError(type, res.status, data?.errors);
}

/**
 * Sends a one-time PIN. Resala generates the code and returns it.
 * @param {string} phone  any accepted form of a Libyan mobile number
 * @param {{serviceName?: string, len?: number, autofill?: boolean, sender?: string, test?: boolean}} [opts]
 * @returns {Promise<ResalaPin>}
 */
export function sendPin(phone, opts = {}) {
  const url = withQuery("/pins", {
    service_name: opts.serviceName,
    len: opts.len,
    autofill: opts.autofill,
    sender: opts.sender ?? process.env.RESALA_SENDER,
    test: opts.test,
  });
  return request("POST", url, { phone: toResalaPhone(phone) });
}

/**
 * Sends an approved template to one or more numbers.
 * @param {string} smsTemplateId
 * @param {ResalaTemplateRecord[]} records
 * @param {{sender?: string, test?: boolean, scheduledAt?: string}} [opts]
 * @returns {Promise<ResalaTemplateResult>}
 */
export function sendTemplate(smsTemplateId, records, opts = {}) {
  const url = withQuery("/messages/send-template", {
    sms_template_id: smsTemplateId,
    sender: opts.sender ?? process.env.RESALA_SENDER,
    test: opts.test,
    scheduled_at: opts.scheduledAt,
  });
  return request("POST", url, { records: records.map((r) => ({ ...r, phone: toResalaPhone(r.phone) })) });
}

/**
 * Lists sent messages.
 * @param {{filters?: string, q?: string, sorts?: string, page?: number, paginate?: number}} [opts]
 * @returns {Promise<ResalaSentPage>}
 */
export function listSent(opts = {}) {
  const url = withQuery("/sent-view", opts);
  return request("GET", url);
}
