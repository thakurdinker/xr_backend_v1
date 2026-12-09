// OpenAI Conversions API sender (utils/openai/sendConversion.js).
//
//  - Identifiers are normalised exactly as OpenAI documents before hashing.
//  - Nothing is sent without an API key, a browser event id, or ad consent.
//  - The request matches the documented shape; temporary failures are retried
//    once with the same event id; nothing ever throws.
//
// No network: the HTTP client is stubbed.
//
// Run: node --test test/
const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  sendOpenAiConversion,
  buildEvent,
  normalizeEmail,
  normalizePhone,
  normalizeName,
  sha256,
} = require("../utils/openai/sendConversion");

const lead = {
  firstname: "Mary Jane",
  lastname: "O'Connor",
  email: "  Mary@Example.COM ",
  phone: "971501234567",
  pageUrl: "https://www.xrealty.ae/get-in-touch/",
  eventId: "evt-123",
  oppref: "opp_abc",
  obref: "ob_456",
  adConsent: true,
};

const leadEvent = (overrides = {}) => ({
  type: "lead_created",
  data: { type: "customer_action" },
  lead,
  ip: "203.0.113.7",
  userAgent: "Mozilla/5.0 test",
  now: 1765180800000,
  ...overrides,
});

const env = { OPENAI_CAPI_KEY: "test-key", OPENAI_PIXEL_ID: "pixel-1" };

// ── normalisation (examples from OpenAI's docs) ──────────────────────

test("phone numbers are normalised as OpenAI documents", () => {
  assert.equal(normalizePhone("+1 (415) 555-2671"), "14155552671");
  assert.equal(normalizePhone("971501234567"), "971501234567");
  assert.equal(normalizePhone("00971501234567"), "971501234567");
  assert.equal(normalizePhone("1234567"), "", "under 8 digits is dropped");
  assert.equal(normalizePhone(""), "");
});

test("names and emails are normalised as OpenAI documents", () => {
  assert.equal(normalizeName("Mary Jane"), "maryjane");
  assert.equal(normalizeName("O'Connor"), "oconnor");
  assert.equal(normalizeName("José"), "josé");
  assert.equal(normalizeEmail("  Mary@Example.COM "), "mary@example.com");
});

test("hashes are lowercase 64-character SHA-256 hex", () => {
  assert.match(sha256("14155552671"), /^[0-9a-f]{64}$/);
  assert.equal(
    sha256("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  );
});

// ── event shape ──────────────────────────────────────────────────────

test("a lead becomes a documented Conversions API event", () => {
  const event = buildEvent(leadEvent());
  assert.deepEqual(event, {
    id: "evt-123",
    type: "lead_created",
    timestamp_ms: 1765180800000,
    action_source: "web",
    source_url: "https://www.xrealty.ae/get-in-touch/",
    oppref: "opp_abc",
    user: {
      emails_sha256: [sha256("mary@example.com")],
      phone_numbers_sha256: [sha256("971501234567")],
      first_names_sha256: [sha256("maryjane")],
      last_names_sha256: [sha256("oconnor")],
      obref: "ob_456",
      ip_address: "203.0.113.7",
      user_agent: "Mozilla/5.0 test",
    },
    data: { type: "customer_action" },
  });
});

test("raw personal data never appears in the event", () => {
  const text = JSON.stringify(buildEvent(leadEvent()));
  for (const raw of ["mary@example.com", "Mary@Example.COM", "971501234567", "Mary", "Connor"]) {
    assert.equal(text.includes(raw), false, raw);
  }
});

test("a custom event carries its custom_event_name", () => {
  const event = buildEvent(
    leadEvent({ type: "custom", customEventName: "brochure_downloaded", data: { type: "custom" } })
  );
  assert.equal(event.type, "custom");
  assert.equal(event.custom_event_name, "brochure_downloaded");
  assert.deepEqual(event.data, { type: "custom" });
});

test("missing details are left out rather than sent empty", () => {
  const event = buildEvent(
    leadEvent({
      lead: { email: "a@b.com", eventId: "e1", adConsent: true, pageUrl: "" },
      ip: undefined,
      userAgent: undefined,
    })
  );
  assert.deepEqual(event.user, { emails_sha256: [sha256("a@b.com")] });
  assert.equal("oppref" in event, false);
  assert.equal(event.source_url, "https://www.xrealty.ae/", "falls back to the site");
});

// ── when nothing is sent ─────────────────────────────────────────────

test("nothing is sent without a key, an event id, or ad consent", async () => {
  let calls = 0;
  const post = async () => {
    calls += 1;
  };
  assert.equal(await sendOpenAiConversion(leadEvent(), { env: {}, post }), "skipped");
  assert.equal(
    await sendOpenAiConversion(leadEvent({ lead: { ...lead, eventId: undefined } }), { env, post }),
    "skipped"
  );
  assert.equal(
    await sendOpenAiConversion(leadEvent({ lead: { ...lead, adConsent: false } }), { env, post }),
    "skipped"
  );
  assert.equal(
    await sendOpenAiConversion(leadEvent({ lead: { ...lead, adConsent: undefined } }), { env, post }),
    "skipped"
  );
  assert.equal(calls, 0);
});

// ── transport ────────────────────────────────────────────────────────

test("the request goes to the documented endpoint with the key", async () => {
  const seen = [];
  const post = async (url, body, config) => {
    seen.push({ url, body, config });
  };
  assert.equal(await sendOpenAiConversion(leadEvent(), { env, post }), "sent");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "https://bzr.openai.com/v1/events?pid=pixel-1");
  assert.equal(seen[0].config.headers.Authorization, "Bearer test-key");
  assert.equal(seen[0].body.integration_source, "xrealty-backend");
  assert.equal(seen[0].body.events.length, 1);
  assert.equal(seen[0].body.events[0].id, "evt-123");
});

test("a temporary failure is retried once with the same event id", async (t) => {
  t.mock.method(console, "error", () => {});
  const ids = [];
  const post = async (url, body) => {
    ids.push(body.events[0].id);
    if (ids.length === 1) throw Object.assign(new Error("boom"), { response: { status: 503 } });
  };
  assert.equal(await sendOpenAiConversion(leadEvent(), { env, post, retryDelayMs: 0 }), "sent");
  assert.deepEqual(ids, ["evt-123", "evt-123"]);
});

test("a rejected request is not retried, and is logged without personal data", async (t) => {
  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args.join(" ")));
  let calls = 0;
  const post = async () => {
    calls += 1;
    throw Object.assign(new Error("bad"), {
      response: { status: 400, data: { error: "invalid event" } },
    });
  };
  assert.equal(await sendOpenAiConversion(leadEvent(), { env, post, retryDelayMs: 0 }), "failed");
  assert.equal(calls, 1);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /lead_created/);
  assert.match(logged[0], /400/);
  assert.equal(logged[0].includes(sha256("mary@example.com")), false);
  assert.equal(logged[0].includes("971501234567"), false);
});

test("a network failure twice resolves to failed, never throws", async (t) => {
  t.mock.method(console, "error", () => {});
  const post = async () => {
    throw Object.assign(new Error("timeout"), { code: "ECONNABORTED" });
  };
  assert.equal(await sendOpenAiConversion(leadEvent(), { env, post, retryDelayMs: 0 }), "failed");
});
