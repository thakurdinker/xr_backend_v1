// OpenAI (ChatGPT Ads) Conversions API: reports a website conversion from the
// server, alongside the browser Measurement Pixel.
//
// Docs: https://developers.openai.com/ads/conversions-api
//
// The website sends each form with:
//   eventId   the id the browser Pixel used for the same conversion, so OpenAI
//             keeps one of the two (same Pixel ID + event name + id)
//   oppref    the Pixel's `__oppref` cookie: the ChatGPT ad click id
//   obref     the Pixel's `__obref` cookie: the Pixel's browser id
//   adConsent whether the visitor allowed advertising cookies
//
// Nothing is sent unless OPENAI_CAPI_KEY is set, the form carried an eventId
// (without it the browser event couldn't be matched and the lead would count
// twice) and the visitor allowed advertising cookies (the same rule the Pixel
// follows). Personal data is normalised and SHA-256 hashed here; only hashes
// leave the server.
//
// Never throws and never delays a lead: call it after the response is sent,
// without awaiting it.

const crypto = require("crypto");
const { default: axios } = require("axios");

const ENDPOINT = "https://bzr.openai.com/v1/events";
const DEFAULT_PIXEL_ID = "Ejst6wcPZS1nWLWpwEZAo8";
const INTEGRATION_SOURCE = "xrealty-backend";
const TIMEOUT_MS = 5000;
const RETRY_DELAY_MS = 1000;
const FALLBACK_SOURCE_URL = "https://www.xrealty.ae/";

// ── normalisation (https://developers.openai.com/ads/measurement-pixel) ──

const sha256 = (text) => crypto.createHash("sha256").update(text, "utf8").digest("hex");

/** Email: trim, lowercase. */
const normalizeEmail = (email) => String(email || "").trim().toLowerCase();

/**
 * Phone: keep the country code; drop whitespace, ( ) . - then a leading "+"
 * and any leading zeroes. Anything outside 8-15 digits isn't a usable number.
 */
const normalizePhone = (phone) => {
  const digits = String(phone || "")
    .replace(/[\s().-]/g, "")
    .replace(/^\+/, "")
    .replace(/^0+/, "");
  return /^\d{8,15}$/.test(digits) ? digits : "";
};

/** Names: lowercase, drop whitespace and ASCII punctuation, keep accents. */
const normalizeName = (name) =>
  String(name || "")
    .toLowerCase()
    .replace(/[\s!-/:-@[-`{-~]/g, "");

const hashedList = (value) => (value ? [sha256(value)] : undefined);

const isHttpUrl = (url) => /^https?:\/\//i.test(String(url || ""));

// ── event ─────────────────────────────────────────────────────────────

/**
 * Build one Conversions API event, or null when it must not be sent.
 *
 * @param {object} input
 * @param {string} input.type        standard event name, or "custom"
 * @param {string} [input.customEventName] required when type is "custom"
 * @param {object} input.data        event data, e.g. { type: "customer_action" }
 * @param {object} input.lead        validated form body (eventId, oppref, ...)
 * @param {string} [input.ip]        visitor IP
 * @param {string} [input.userAgent] visitor user agent
 * @param {number} [input.now]       timestamp in ms (tests)
 */
const buildEvent = ({ type, customEventName, data, lead = {}, ip, userAgent, now }) => {
  if (!lead.eventId || lead.adConsent !== true) return null;

  const user = {
    emails_sha256: hashedList(normalizeEmail(lead.email)),
    phone_numbers_sha256: hashedList(normalizePhone(lead.phone)),
    first_names_sha256: hashedList(normalizeName(lead.firstname)),
    last_names_sha256: hashedList(normalizeName(lead.lastname)),
    obref: lead.obref || undefined,
    ip_address: ip || undefined,
    user_agent: userAgent || undefined,
  };

  const event = {
    id: lead.eventId,
    type,
    ...(type === "custom" ? { custom_event_name: customEventName } : {}),
    timestamp_ms: now ?? Date.now(),
    action_source: "web",
    source_url: isHttpUrl(lead.pageUrl) ? lead.pageUrl : FALLBACK_SOURCE_URL,
    ...(lead.oppref ? { oppref: lead.oppref } : {}),
    user: JSON.parse(JSON.stringify(user)), // drop undefined fields
    data,
  };
  return event;
};

// ── transport ─────────────────────────────────────────────────────────

const isRetryable = (err) => {
  const status = err?.response?.status;
  return !status || status === 429 || status >= 500;
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Send one conversion. Resolves to "sent", "skipped" or "failed"; never
 * rejects. `deps` lets tests swap the HTTP client, env and retry delay.
 */
const sendOpenAiConversion = async (input, deps = {}) => {
  const env = deps.env || process.env;
  const post = deps.post || axios.post;
  const retryDelay = deps.retryDelayMs ?? RETRY_DELAY_MS;

  try {
    const apiKey = env.OPENAI_CAPI_KEY;
    const pixelId = env.OPENAI_PIXEL_ID || DEFAULT_PIXEL_ID;
    if (!apiKey) return "skipped";

    const event = buildEvent(input);
    if (!event) return "skipped";

    const url = `${ENDPOINT}?pid=${encodeURIComponent(pixelId)}`;
    const body = { events: [event], integration_source: INTEGRATION_SOURCE };
    const config = {
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      timeout: TIMEOUT_MS,
    };

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        await post(url, body, config);
        return "sent";
      } catch (err) {
        // Same event id on the retry, so OpenAI can't count it twice.
        if (attempt === 1 && isRetryable(err)) {
          await wait(retryDelay);
          continue;
        }
        // Log the status and OpenAI's message only: never the payload, which
        // holds the visitor's (hashed) details.
        console.error(
          `[openai-capi] ${event.custom_event_name || event.type} not sent:`,
          err?.response?.status || err?.code || "error",
          JSON.stringify(err?.response?.data ?? "").slice(0, 300)
        );
        return "failed";
      }
    }
    return "failed";
  } catch (err) {
    console.error("[openai-capi] unexpected error:", err?.message);
    return "failed";
  }
};

module.exports = {
  sendOpenAiConversion,
  buildEvent,
  normalizeEmail,
  normalizePhone,
  normalizeName,
  sha256,
};
