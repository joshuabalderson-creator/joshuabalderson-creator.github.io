const ATTRIBUTION_KEYS = [
  "gclid",
  "fbclid",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
];
const STORAGE_KEY = "qp_attr_v1";
const GCLID_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const FORMSPREE_URL = "https://formspree.io/f/xlgzvjbo";
const SUPABASE_URL = "https://yludagaykritpipczgvy.supabase.co/rest/v1/quote_requests";
const SUPABASE_KEY = "sb_publishable_8kWbOy8zI8EsdhLkRtpgTw_NzEK0ylz";
const SUPABASE_TIMEOUT_MS = 8000;
const FORMSPREE_TIMEOUT_MS = 15000;
const GOOGLE_ADS_ID = "AW-18632237562";
const GOOGLE_ADS_SEND_TO = "AW-18632237562/YScqCJutsMsdEPrDxbRF";
const MAX_PARAM_LENGTH = 2000;

function blankAttribution() {
  const values = {};
  for (const key of ATTRIBUTION_KEYS) values[key] = null;
  values.landing_url = null;
  return values;
}

function clip(value) {
  if (value == null) return "";
  const text = String(value).trim();
  if (!text) return "";
  return text.slice(0, MAX_PARAM_LENGTH);
}

function paramsFromLocation(search = "", hash = "") {
  const query = search.startsWith("?") ? search.slice(1) : search;
  const params = new URLSearchParams(query);
  const hashBody = hash.startsWith("#") ? hash.slice(1) : hash;
  const hashQuery = hashBody.includes("?") ? hashBody.slice(hashBody.indexOf("?") + 1) : "";
  if (hashQuery) {
    const extra = new URLSearchParams(hashQuery);
    for (const key of ATTRIBUTION_KEYS) {
      if (!params.get(key) && extra.get(key)) params.set(key, extra.get(key));
    }
  }
  const incoming = {};
  for (const key of ATTRIBUTION_KEYS) {
    const value = clip(params.get(key));
    if (value) incoming[key] = value;
  }
  return incoming;
}

function readRecord(store, now) {
  if (!store) return {};
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    if (typeof parsed.expiresAt !== "number" || now > parsed.expiresAt) return {};
    return parsed;
  } catch {
    return {};
  }
}

function pickValues(record) {
  const values = {};
  for (const key of ATTRIBUTION_KEYS) {
    const value = clip(record[key]);
    if (value) values[key] = value;
  }
  return values;
}

function writeRecord(store, record) {
  if (!store) return;
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(record));
  } catch {
    /* private mode and some in-app browsers block storage */
  }
}

function removeRecord(store) {
  if (!store) return;
  try {
    store.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

function captureAttribution({
  search = "",
  hash = "",
  href = "",
  localStorage,
  sessionStorage,
  now = Date.now(),
} = {}) {
  const incoming = paramsFromLocation(search, hash);
  const previous = readRecord(localStorage, now);
  const previousValues = pickValues(previous);
  const merged = { ...previousValues, ...incoming };
  const hasValues = ATTRIBUTION_KEYS.some((key) => merged[key]);
  if (!hasValues) {
    removeRecord(localStorage);
    removeRecord(sessionStorage);
    return blankAttribution();
  }
  const record = {
    ...merged,
    expiresAt: Object.keys(incoming).length ? now + GCLID_TTL_MS : previous.expiresAt || now + GCLID_TTL_MS,
    landing_url: clip(previous.landing_url) || clip(href) || "",
  };
  writeRecord(localStorage, record);
  writeRecord(sessionStorage, record);
  return readAttribution({ search, hash, href, localStorage, sessionStorage, now });
}

function readAttribution({
  search = "",
  hash = "",
  href = "",
  localStorage,
  sessionStorage,
  now = Date.now(),
} = {}) {
  const local = pickValues(readRecord(localStorage, now));
  const session = pickValues(readRecord(sessionStorage, now));
  const incoming = paramsFromLocation(search, hash);
  const merged = { ...local, ...session, ...incoming };
  const result = blankAttribution();
  for (const key of ATTRIBUTION_KEYS) result[key] = merged[key] || null;
  const localRecord = readRecord(localStorage, now);
  const sessionRecord = readRecord(sessionStorage, now);
  result.landing_url =
    clip(localRecord.landing_url) ||
    clip(sessionRecord.landing_url) ||
    (Object.keys(incoming).length ? clip(href) : "") ||
    null;
  return result;
}

function toE164Au(phone) {
  if (phone == null) return null;
  let compact = String(phone).trim().replace(/[^\d+]/g, "");
  if (!compact) return null;
  if (compact.startsWith("0011")) compact = `+${compact.slice(4)}`;
  else if (compact.startsWith("00")) compact = `+${compact.slice(2)}`;
  if (compact.startsWith("+")) {
    const international = `+${compact.slice(1).replace(/\D/g, "")}`;
    return /^\+[1-9]\d{7,14}$/.test(international) ? international : null;
  }
  let digits = compact.replace(/\D/g, "");
  if (digits.startsWith("0")) digits = `61${digits.slice(1)}`;
  else if (!(digits.startsWith("61") && digits.length >= 11)) {
    if (digits.length === 9) digits = `61${digits}`;
    else return null;
  }
  if (!/^61\d{9}$/.test(digits)) return null;
  return `+${digits}`;
}

function metresFromDesigns(designs) {
  if (!Array.isArray(designs) || designs.length === 0) return null;
  let sum = 0;
  let any = false;
  for (const design of designs) {
    const mm = design && design.lengthMm;
    if (typeof mm === "number" && Number.isFinite(mm) && mm > 0) {
      sum += mm / 1000;
      any = true;
    }
  }
  if (!any) return null;
  return Math.round(sum * 100) / 100;
}

function orNull(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text ? text : null;
}

async function postJson(url, { fetchImpl, timeoutMs, headers, body }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    let text = "";
    try {
      text = await response.text();
    } catch {
      text = "";
    }
    return { ok: response.ok, status: response.status, body: text.slice(0, 500) };
  } catch (error) {
    const name = error && error.name;
    return {
      ok: false,
      status: 0,
      body: "",
      error: name === "AbortError" || name === "TimeoutError" ? "timeout" : (error && error.message) || "failed",
    };
  } finally {
    clearTimeout(timer);
  }
}

function browserEnv() {
  return {
    search: window.location.search,
    hash: window.location.hash,
    href: window.location.href,
    referrer: typeof document !== "undefined" ? document.referrer : "",
    userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "",
    localStorage: window.localStorage,
    sessionStorage: window.sessionStorage,
  };
}

async function saveLead(input, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const nowMs = deps.nowMs ?? Date.now();
  const submittedAt = input.submittedAt || new Date(nowMs).toISOString();
  const env = deps.env || (typeof window !== "undefined" ? browserEnv() : null);
  let attribution = blankAttribution();
  if (env) {
    try {
      attribution = captureAttribution({
        search: env.search || "",
        hash: env.hash || "",
        href: env.href || "",
        localStorage: env.localStorage,
        sessionStorage: env.sessionStorage,
        now: nowMs,
      });
    } catch {
      attribution = blankAttribution();
    }
  }

  const pageUrl = input.page_url || (env && env.href) || "";
  const metres =
    typeof input.metres === "number" && Number.isFinite(input.metres) ? input.metres : null;
  const formspreeBody = {
    _subject: `Quote request from ${input.name}, ${input.suburb}`,
    name: input.name,
    phone: input.phone,
    email: input.email,
    suburb: input.suburb,
    product: input.product || "",
    metres: metres == null ? "" : metres,
    design_summary: input.design_summary || "",
    page_url: pageUrl,
    gclid: attribution.gclid || "",
    fbclid: attribution.fbclid || "",
    utm_source: attribution.utm_source || "",
    utm_medium: attribution.utm_medium || "",
    utm_campaign: attribution.utm_campaign || "",
    utm_term: attribution.utm_term || "",
    utm_content: attribution.utm_content || "",
    submitted_at: submittedAt,
    source: "quote_builder",
  };

  const extra = input.extra && typeof input.extra === "object" ? { ...input.extra } : {};
  if (attribution.landing_url && extra.landing_url == null) extra.landing_url = attribution.landing_url;

  const supabaseBody = {
    name: input.name,
    phone: input.phone,
    email: input.email,
    suburb: input.suburb,
    product: orNull(input.product),
    metres,
    design_summary: orNull(input.design_summary),
    page_url: orNull(pageUrl),
    referrer: orNull(input.referrer != null ? input.referrer : env && env.referrer),
    user_agent: orNull(input.user_agent != null ? input.user_agent : env && env.userAgent),
    gclid: attribution.gclid,
    fbclid: attribution.fbclid,
    utm_source: attribution.utm_source,
    utm_medium: attribution.utm_medium,
    utm_campaign: attribution.utm_campaign,
    utm_term: attribution.utm_term,
    utm_content: attribution.utm_content,
    source: "quote_builder",
    submitted_at: submittedAt,
    extra,
  };

  const formspreeUrl = deps.formspreeUrl || FORMSPREE_URL;
  const supabaseUrl = deps.supabaseUrl || SUPABASE_URL;
  const supabaseKey = deps.supabaseKey || SUPABASE_KEY;
  const [formspree, supabase] = await Promise.all([
    postJson(formspreeUrl, {
      fetchImpl,
      timeoutMs: deps.formspreeTimeoutMs ?? FORMSPREE_TIMEOUT_MS,
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: formspreeBody,
    }),
    postJson(supabaseUrl, {
      fetchImpl,
      timeoutMs: deps.supabaseTimeoutMs ?? SUPABASE_TIMEOUT_MS,
      headers: {
        apikey: supabaseKey,
        Authorization: `Bearer ${supabaseKey}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: supabaseBody,
    }),
  ]);

  return {
    saved: Boolean(formspree.ok || supabase.ok),
    formspree,
    supabase,
    formspreeBody,
    supabaseBody,
  };
}

function trackGoogleConversion({ email, phone, gtag } = {}) {
  const fn = gtag || (typeof window !== "undefined" ? window.gtag : undefined);
  if (typeof fn !== "function") return false;
  const userData = {};
  if (email && String(email).trim()) userData.email = String(email).trim().toLowerCase();
  const phoneNumber = toE164Au(phone);
  if (phoneNumber) userData.phone_number = phoneNumber;
  if (Object.keys(userData).length) fn("set", "user_data", userData);
  fn("event", "conversion", { send_to: GOOGLE_ADS_SEND_TO });
  return true;
}

function openMailto(url) {
  if (typeof window !== "undefined") window.location.href = url;
}

const qpLeads = {
  ATTRIBUTION_KEYS,
  STORAGE_KEY,
  GCLID_TTL_MS,
  FORMSPREE_URL,
  SUPABASE_URL,
  SUPABASE_KEY,
  SUPABASE_TIMEOUT_MS,
  GOOGLE_ADS_ID,
  GOOGLE_ADS_SEND_TO,
  captureAttribution,
  readAttribution,
  toE164Au,
  metresFromDesigns,
  saveLead,
  trackGoogleConversion,
  openMailto,
};

if (typeof window !== "undefined") {
  window.qpLeads = qpLeads;
  try {
    captureAttribution({
      search: window.location.search,
      hash: window.location.hash,
      href: window.location.href,
      localStorage: window.localStorage,
      sessionStorage: window.sessionStorage,
    });
  } catch {
    /* attribution is best-effort; submit still works without it */
  }
}

export {
  ATTRIBUTION_KEYS,
  STORAGE_KEY,
  GCLID_TTL_MS,
  FORMSPREE_URL,
  SUPABASE_URL,
  SUPABASE_KEY,
  SUPABASE_TIMEOUT_MS,
  GOOGLE_ADS_ID,
  GOOGLE_ADS_SEND_TO,
  captureAttribution,
  readAttribution,
  toE164Au,
  metresFromDesigns,
  saveLead,
  trackGoogleConversion,
  openMailto,
};
