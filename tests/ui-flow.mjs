import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire("/home/ubuntu/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/package.json");
const { chromium } = require("playwright");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const artifacts = "/opt/cursor/artifacts";
const port = 8765;
const quoteUrl =
  `http://127.0.0.1:${port}/?view=quote&cart=c1~glass-pool` +
  `&gclid=test-gclid-123&fbclid=test-fbclid-456` +
  `&utm_source=google&utm_medium=cpc&utm_campaign=pool-fence&utm_term=glass&utm_content=ad1`;

function startServer() {
  const child = spawn("python3", ["-m", "http.server", String(port), "--bind", "127.0.0.1"], {
    cwd: root,
    stdio: "ignore",
  });
  return child;
}

async function waitForServer() {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/index.html`);
      if (response.ok) return;
    } catch {
      /* server still booting */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("local site did not start");
}

async function blockAds(page) {
  await page.route(/facebook\.net|facebook\.com|googletagmanager\.com|google-analytics\.com|doubleclick\.net|googleadservices\.com/, (route) =>
    route.abort(),
  );
}

async function openQuote(page) {
  await page.goto(quoteUrl, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "Request a quote" }).waitFor({ timeout: 10000 });
}

async function fillQuote(page, { name, suburb, email = "ada@example.com", phone = "0400 111 222" }) {
  await page.locator("#name").fill(name);
  await page.locator("#phone").fill(phone);
  await page.locator("#email").fill(email);
  await page.locator("#suburb").fill(suburb);
}

function trackers(page) {
  return page.evaluate(() => {
    const lead = (window.fbq && window.fbq.queue ? window.fbq.queue : [])
      .map((entry) => Array.from(entry))
      .filter((entry) => entry[0] === "track" && entry[1] === "Lead");
    const dataLayer = (window.dataLayer || []).map((entry) => Array.from(entry));
    return { lead, dataLayer };
  });
}

async function mockedFlow(browser) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    recordVideo: { dir: "/tmp/qp-videos", size: { width: 390, height: 844 } },
  });
  const page = await context.newPage();
  const posts = [];
  await blockAds(page);
  await page.route(/formspree\.io|supabase\.co/, async (route) => {
    const request = route.request();
    const url = request.url();
    const post = {
      url,
      headers: request.headers(),
      body: request.postDataJSON(),
    };
    posts.push(post);
    if (url.includes("mode=fail")) {
      await route.fulfill({ status: 500, contentType: "application/json", body: '{"ok":false}' });
      return;
    }
    if (url.includes("formspree")) {
      await route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' });
      return;
    }
    await route.fulfill({ status: 201, body: "" });
  });

  const consoleErrors = [];
  page.on("pageerror", (error) => consoleErrors.push(String(error)));

  await openQuote(page);
  const stored = await page.evaluate(() => ({
    local: JSON.parse(localStorage.getItem("qp_attr_v1")),
    search: location.search,
  }));
  if (!stored.local || stored.local.gclid !== "test-gclid-123") {
    throw new Error(`attribution missing after load: ${JSON.stringify(stored)}`);
  }
  if (stored.search.includes("gclid=")) {
    throw new Error(`app left gclid in the URL: ${stored.search}`);
  }

  await page.getByRole("button", { name: "Send this design" }).click();
  await page.getByText("Enter your name.").waitFor();
  if (posts.length !== 0) throw new Error("validation submitted the lead");

  await fillQuote(page, { name: "Ada Lovelace", suburb: "Mandurah" });
  await page.locator("#message").fill("Please call after 4.");
  await page.evaluate(() => {
    window.__mails = [];
    window.qpLeads.openMailto = (url) => window.__mails.push(url);
    const form = document.querySelector("form");
    form.requestSubmit();
    form.requestSubmit();
  });
  await page.getByRole("heading", { name: /We've got it/ }).waitFor({ timeout: 10000 });
  const formspreePosts = posts.filter((post) => post.url.includes("formspree"));
  const supabasePosts = posts.filter((post) => post.url.includes("supabase"));
  if (formspreePosts.length !== 1 || supabasePosts.length !== 1) {
    throw new Error(`expected one post each, got formspree ${formspreePosts.length} supabase ${supabasePosts.length}`);
  }
  const body = formspreePosts[0].body;
  if (body.name !== "Ada Lovelace" || body.suburb !== "Mandurah" || body.email !== "ada@example.com") {
    throw new Error(`unexpected formspree body ${JSON.stringify(body)}`);
  }
  if (body.source !== "quote_builder" || body.gclid !== "test-gclid-123" || body.utm_campaign !== "pool-fence") {
    throw new Error(`attribution missing on submit ${JSON.stringify(body)}`);
  }
  if (!String(body.design_summary).includes("Ada Lovelace") || !String(body.design_summary).includes("Mandurah")) {
    throw new Error(`design summary missing contact ${body.design_summary}`);
  }
  if (body.metres !== 10) throw new Error(`expected 10 metres, got ${body.metres}`);
  if (!String(body.product).toLowerCase().includes("glass")) throw new Error(`product ${body.product}`);
  if (formspreePosts[0].headers.accept !== "application/json") throw new Error("missing formspree accept header");
  const supabase = supabasePosts[0];
  if (!supabase.headers.authorization || !supabase.headers.apikey) throw new Error("missing supabase auth headers");
  if (supabase.headers.prefer !== "return=minimal") throw new Error(`prefer ${supabase.headers.prefer}`);
  if ("id" in supabase.body || "created_at" in supabase.body) throw new Error("supabase body included id or created_at");
  if (supabase.body.extra.landing_url.includes("gclid=test-gclid-123") !== true) {
    throw new Error(`landing url ${supabase.body.extra.landing_url}`);
  }
  if (supabase.body.extra.message !== "Please call after 4.") throw new Error("full message was not saved");

  const tracked = await trackers(page);
  if (tracked.lead.length !== 1) throw new Error(`expected one Lead, got ${JSON.stringify(tracked.lead)}`);
  if (tracked.lead[0][2].content_category !== "quote") throw new Error("Lead params missing");
  const conversion = tracked.dataLayer.filter((entry) => entry[0] === "event" && entry[1] === "conversion");
  const userData = tracked.dataLayer.filter((entry) => entry[0] === "set" && entry[1] === "user_data");
  if (conversion.length !== 1) throw new Error(`conversion count ${conversion.length}`);
  if (conversion[0][2].send_to !== "AW-18632237562/YScqCJutsMsdEPrDxbRF") throw new Error("wrong send_to");
  if (userData.at(-1)[2].email !== "ada@example.com" || userData.at(-1)[2].phone_number !== "+61400111222") {
    throw new Error(`user data ${JSON.stringify(userData.at(-1))}`);
  }
  const userIndex = tracked.dataLayer.lastIndexOf(userData.at(-1));
  const conversionIndex = tracked.dataLayer.lastIndexOf(conversion[0]);
  if (!(userIndex < conversionIndex)) throw new Error("user_data was not set before the conversion");
  await page.getByText("Your design").waitFor();
  const mailsBefore = await page.evaluate(() => window.__mails);
  if (mailsBefore.length !== 0) throw new Error("submit opened a mail client");
  await page.getByRole("button", { name: "Also email us a copy" }).click();
  const mailsAfter = await page.evaluate(() => window.__mails);
  if (!mailsAfter[0] || !mailsAfter[0].startsWith("mailto:admin@qpfencing.com.au")) {
    throw new Error(`optional mailto missing ${mailsAfter[0]}`);
  }
  fs.mkdirSync(artifacts, { recursive: true });
  await page.screenshot({ path: path.join(artifacts, "quote_thanks_mobile.png"), fullPage: true });

  if (consoleErrors.length) throw new Error(consoleErrors.join("\n"));
  const video = page.video();
  await context.close();
  return { video: video ? await video.path() : null };
}

async function failureFlow(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const posts = [];
  await blockAds(page);
  await page.route(/formspree\.io|supabase\.co/, async (route) => {
    posts.push(route.request().url());
    await route.fulfill({ status: 500, contentType: "application/json", body: '{"ok":false}' });
  });
  await page.addInitScript(() => {
    window.__mails = [];
  });
  await openQuote(page);
  await page.evaluate(() => {
    window.qpLeads.openMailto = (url) => window.__mails.push(url);
  });
  await fillQuote(page, { name: "Ada Lovelace", suburb: "Mandurah" });
  await page.getByRole("button", { name: "Send this design" }).click();
  await page.getByRole("alert").getByText("(08) 9511 4046").waitFor();
  await page.getByRole("button", { name: "Email us instead" }).click();
  const nameValue = await page.locator("#name").inputValue();
  if (nameValue !== "Ada Lovelace") throw new Error("form was cleared after a failed save");
  const mails = await page.evaluate(() => window.__mails);
  if (!mails[0] || !mails[0].startsWith("mailto:admin@qpfencing.com.au")) {
    throw new Error(`fallback mailto ${mails[0]}`);
  }
  if (!mails[0].includes("Ada")) throw new Error("mailto body missing the design");
  const tracked = await trackers(page);
  if (tracked.lead.length !== 0) throw new Error("Lead fired on failure");
  if (tracked.dataLayer.some((entry) => entry[1] === "conversion")) throw new Error("conversion fired on failure");
  await page.screenshot({ path: path.join(artifacts, "quote_save_error_desktop.png"), fullPage: true });
  await context.close();
  if (posts.length < 2) throw new Error(`expected both endpoints to be attempted, got ${posts.length}`);
}

async function partialFlow(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await blockAds(page);
  let supabaseStarted = 0;
  await page.route(/formspree\.io/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' }),
  );
  await page.route(/supabase\.co/, (route) => {
    supabaseStarted += 1;
    route.request().frame();
  });
  await openQuote(page);
  await fillQuote(page, { name: "Ada Lovelace", suburb: "Mandurah" });
  const started = Date.now();
  await page.getByRole("button", { name: "Send this design" }).click();
  await page.getByRole("heading", { name: /We've got it/ }).waitFor({ timeout: 12000 });
  const elapsed = Date.now() - started;
  if (elapsed > 11000) throw new Error(`supabase blocked the thanks screen for ${elapsed}ms`);
  if (supabaseStarted !== 1) throw new Error("supabase was not attempted");
  const tracked = await trackers(page);
  if (tracked.lead.length !== 1) throw new Error("Lead missing when only formspree succeeded");
  await context.close();
}

async function liveFlow(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const results = [];
  await blockAds(page);
  await page.route(/formspree\.io|supabase\.co/, async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    results.push({ url: route.request().url(), status: response.status(), body: body.slice(0, 500) });
    await route.fulfill({ response });
  });
  await openQuote(page);
  await fillQuote(page, {
    name: "TEST - please ignore",
    suburb: "Test",
    email: "test-ignore@example.com",
    phone: "0400 000 000",
  });
  await page.locator("#message").fill("TEST - please ignore. Automated lead-save check.");
  await page.getByRole("button", { name: "Send this design" }).click();
  await page.getByRole("heading", { name: /We've got it/ }).waitFor({ timeout: 20000 });
  await context.close();
  return results;
}

const server = startServer();
let browser;
try {
  await waitForServer();
  browser = await chromium.launch({
    executablePath: "/usr/local/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const success = await mockedFlow(browser);
  await failureFlow(browser);
  await partialFlow(browser);
  let live = null;
  if (process.env.LIVE === "1") live = await liveFlow(browser);
  const report = { ok: true, video: success.video, live };
  fs.mkdirSync(artifacts, { recursive: true });
  fs.writeFileSync(path.join(artifacts, "ui-flow-report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (browser) await browser.close();
  server.kill();
}
