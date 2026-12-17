import assert from "node:assert/strict";
import fs from "fs";
import test from "node:test";
import {
  GCLID_TTL_MS,
  GOOGLE_ADS_SEND_TO,
  STORAGE_KEY,
  captureAttribution,
  metresFromDesigns,
  readAttribution,
  saveLead,
  toE164Au,
  trackGoogleConversion,
} from "../assets/qp-leads.js";

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  };
}

function env(search, href = `https://quote.qpfencing.com.au/${search}`) {
  return {
    search,
    hash: "",
    href,
    localStorage: memoryStorage(),
    sessionStorage: memoryStorage(),
  };
}

test("converts Australian numbers to E.164 and leaves other numbers alone", () => {
  assert.equal(toE164Au("0400 111 222"), "+61400111222");
  assert.equal(toE164Au("(08) 9511 4046"), "+61895114046");
  assert.equal(toE164Au("+61 400 111 222"), "+61400111222");
  assert.equal(toE164Au("61400111222"), "+61400111222");
  assert.equal(toE164Au("400111222"), "+61400111222");
  assert.equal(toE164Au("0011 61 400 111 222"), "+61400111222");
  assert.equal(toE164Au("+1 415 555 0123"), "+14155550123");
  assert.equal(toE164Au("12345"), null);
  assert.equal(toE164Au(""), null);
  assert.equal(toE164Au("call me"), null);
});

test("keeps gclid for 90 days after the landing URL is gone", () => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  const page = env("?gclid=CLICK123&utm_source=google&utm_medium=cpc&utm_campaign=pool&utm_term=glass&utm_content=ad1&fbclid=FB1");
  const captured = captureAttribution({ ...page, now });
  assert.equal(captured.gclid, "CLICK123");
  assert.equal(captured.utm_campaign, "pool");
  assert.equal(captured.fbclid, "FB1");
  assert.equal(captured.landing_url, page.href);

  const later = readAttribution({
    search: "?view=quote&cart=c1~glass-pool",
    hash: "",
    href: "https://quote.qpfencing.com.au/?view=quote",
    localStorage: page.localStorage,
    sessionStorage: page.sessionStorage,
    now: now + 89 * 24 * 60 * 60 * 1000,
  });
  assert.equal(later.gclid, "CLICK123");
  assert.equal(later.utm_source, "google");
  assert.equal(later.utm_term, "glass");

  const expired = readAttribution({
    search: "",
    hash: "",
    href: page.href,
    localStorage: page.localStorage,
    sessionStorage: memoryStorage(),
    now: now + GCLID_TTL_MS + 1000,
  });
  assert.equal(expired.gclid, null);

  const stored = JSON.parse(page.localStorage.getItem(STORAGE_KEY));
  assert.equal(stored.expiresAt, now + GCLID_TTL_MS);
});

test("a new click replaces the stored gclid", () => {
  const page = env("?gclid=FIRST");
  captureAttribution({ ...page, now: 1_000 });
  const next = captureAttribution({
    search: "?gclid=SECOND",
    hash: "",
    href: "https://quote.qpfencing.com.au/?gclid=SECOND",
    localStorage: page.localStorage,
    sessionStorage: page.sessionStorage,
    now: 2_000,
  });
  assert.equal(next.gclid, "SECOND");
});

test("metres come from design lengths", () => {
  assert.equal(metresFromDesigns([{ lengthMm: 10000 }, { lengthMm: 2500 }]), 12.5);
  assert.equal(metresFromDesigns([{ lengthMm: 0 }, {}]), null);
  assert.equal(metresFromDesigns([]), null);
});

test("saves when either endpoint succeeds and never throws on supabase failure", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    if (String(url).includes("formspree")) return { ok: true, status: 200, text: async () => '{"ok":true}' };
    return { ok: false, status: 503, text: async () => "unavailable" };
  };
  const page = env("?gclid=CLICK123&utm_source=google&utm_medium=cpc&utm_campaign=pool");
  const result = await saveLead(
    {
      name: "Ada",
      phone: "0400 111 222",
      email: "Ada@Example.com",
      suburb: "Mandurah",
      product: "Frameless glass pool fencing",
      metres: 10,
      design_summary: "Quote request for QP",
      page_url: "https://quote.qpfencing.com.au/?view=quote",
      referrer: "https://facebook.com/",
      user_agent: "TestAgent",
      extra: { contact: "visit" },
      submittedAt: "2026-12-13T00:00:00.000Z",
    },
    { fetchImpl, env: page, nowMs: Date.parse("2026-12-13T00:00:00.000Z") },
  );
  assert.equal(result.saved, true);
  assert.equal(result.formspree.status, 200);
  assert.equal(result.supabase.status, 503);
  assert.equal(calls.length, 2);

  const formspree = calls.find((call) => call.url.includes("formspree"));
  assert.equal(formspree.options.headers.Accept, "application/json");
  assert.equal(formspree.options.headers["Content-Type"], "application/json");
  assert.equal(formspree.body._subject, "Quote request from Ada, Mandurah");
  assert.equal(formspree.body.email, "Ada@Example.com");
  assert.equal(formspree.body.source, "quote_builder");
  assert.equal(formspree.body.gclid, "CLICK123");
  assert.equal(formspree.body.utm_campaign, "pool");
  assert.equal(formspree.body.metres, 10);
  assert.equal(formspree.body.submitted_at, "2026-12-13T00:00:00.000Z");

  const supabase = calls.find((call) => call.url.includes("supabase"));
  assert.equal(supabase.options.headers.Prefer, "return=minimal");
  assert.match(supabase.options.headers.Authorization, /^Bearer sb_publishable_/);
  assert.equal(supabase.options.headers.apikey, supabase.options.headers.Authorization.slice("Bearer ".length));
  assert.equal(supabase.body.metres, 10);
  assert.equal(supabase.body.gclid, "CLICK123");
  assert.equal(supabase.body.referrer, "https://facebook.com/");
  assert.equal(supabase.body.extra.contact, "visit");
  assert.equal(supabase.body.extra.landing_url.includes("gclid=CLICK123"), true);
  assert.equal("id" in supabase.body, false);
  assert.equal("created_at" in supabase.body, false);
  assert.equal(supabase.body.source, "quote_builder");
});

test("a supabase success still counts when formspree fails", async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes("formspree")) return { ok: false, status: 422, text: async () => "no" };
    return { ok: true, status: 201, text: async () => "" };
  };
  const result = await saveLead(
    { name: "Ada", phone: "1", email: "a@b.co", suburb: "Peel", product: "", metres: null, design_summary: "Summary" },
    { fetchImpl, env: env(""), nowMs: 10 },
  );
  assert.equal(result.saved, true);
  assert.equal(result.formspree.status, 422);
  assert.equal(result.supabase.status, 201);
  assert.equal(result.formspreeBody.metres, "");
  assert.equal(result.supabaseBody.metres, null);
});

test("both failures are not saved and a slow supabase call times out", async () => {
  const fetchImpl = (url, options) => {
    if (String(url).includes("supabase")) {
      return new Promise((resolve, reject) => {
        const abort = () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        };
        if (options.signal.aborted) abort();
        options.signal.addEventListener("abort", abort);
      });
    }
    return Promise.resolve({ ok: false, status: 500, text: async () => "down" });
  };
  const started = Date.now();
  const result = await saveLead(
    { name: "Ada", phone: "1", email: "a@b.co", suburb: "Peel", metres: null, design_summary: "" },
    { fetchImpl, env: env(""), supabaseTimeoutMs: 40, formspreeTimeoutMs: 40, nowMs: 10 },
  );
  assert.equal(result.saved, false);
  assert.equal(result.formspree.status, 500);
  assert.equal(result.supabase.status, 0);
  assert.equal(result.supabase.error, "timeout");
  assert.ok(Date.now() - started < 1000);
});

test("google conversion is sent only through gtag with enhanced user data", () => {
  const calls = [];
  const gtag = (...args) => calls.push(args);
  assert.equal(trackGoogleConversion({ email: " Ada@Example.com ", phone: "0400 111 222", gtag }), true);
  assert.deepEqual(calls[0], ["set", "user_data", { email: "ada@example.com", phone_number: "+61400111222" }]);
  assert.deepEqual(calls[1], ["event", "conversion", { send_to: GOOGLE_ADS_SEND_TO }]);
  calls.length = 0;
  trackGoogleConversion({ email: "ada@example.com", phone: "nope", gtag });
  assert.deepEqual(calls[0][2], { email: "ada@example.com" });
});

test("the served bundle saves before the Meta Lead event and keeps the pixel id", () => {
  const bundle = fs.readFileSync(new URL("../assets/index-BMcqrGh1.js", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const fallback = fs.readFileSync(new URL("../404.html", import.meta.url), "utf8");
  const start = bundle.indexOf("function qp(){");
  const end = bundle.indexOf("function Jp(", start);
  const quote = bundle.slice(start, end);
  assert.ok(quote.indexOf("saveLead") < quote.indexOf("Ut(`Lead`"));
  assert.equal(quote.includes("window.location.href=D"), false);
  assert.equal(quote.includes("Send this design"), true);
  assert.equal(quote.includes("Also email us a copy"), true);
  assert.equal(quote.includes("Email us instead"), true);
  assert.equal(bundle.includes("4457980074442085"), true);
  assert.equal(
    bundle.includes("function Ut(e,t){typeof window<`u`&&window.fbq&&(t?window.fbq(`track`,e,t):window.fbq(`track`,e))}"),
    true,
  );
  assert.equal(
    bundle.includes("function qpTrackCustom(e,t){typeof window<`u`&&window.fbq&&(t?window.fbq(`trackCustom`,e,t):window.fbq(`trackCustom`,e))}"),
    true,
  );
  assert.equal(bundle.includes("Ut(`Lead`,qpLead(e))"), true);
  assert.equal(bundle.includes("qpTrackCustom(`DownloadQuote`,qpDesigns(e))"), true);
  assert.equal(bundle.includes("Ut(`AddToCart`,qpDesigns([a.current.design]))"), true);
  assert.equal(bundle.includes("Ut(`InitiateCheckout`,qpDesigns((t.project||[]).map(e=>e&&e.design).filter(Boolean)))"), true);
  assert.equal(bundle.includes("qpTrackCustom(`CopyQuoteSummary`,qpDesigns(e.map(e=>e.design)))"), true);
  assert.equal(bundle.includes("Ut(`Contact`,{content_name:`Call us`})"), true);
  assert.equal(bundle.includes("Ut(`Contact`,{content_name:t})"), true);
  assert.equal(quote.includes("qpTrackCustom(`Lead`"), false);
  assert.equal(quote.includes("Ut(`Lead`,qpLead(e))"), true);
  for (const page of [html, fallback]) {
    assert.equal(page.includes("AW-18632237562"), true);
    assert.equal(page.includes("allow_enhanced_conversions: true"), true);
    assert.equal(page.includes("/assets/qp-leads.js?v=lead-save"), true);
    assert.equal(page.includes("/assets/index-BMcqrGh1.js?v=pixel-funnel"), true);
  }
});
