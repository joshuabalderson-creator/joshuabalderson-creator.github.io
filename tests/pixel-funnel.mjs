import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire("/home/ubuntu/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/package.json");
const { chromium } = require("playwright");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const artifacts = "/opt/cursor/artifacts";
const port = 8767;

function startServer() {
  return spawn("python3", ["-m", "http.server", String(port), "--bind", "127.0.0.1"], {
    cwd: root,
    stdio: "ignore",
  });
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

async function pixels(page) {
  return page.evaluate(() => {
    const queue = window.fbq && window.fbq.queue ? window.fbq.queue : [];
    return queue.map((entry) => {
      const args = Array.from(entry);
      return { method: args[0], name: args[1], params: args[2] ?? null };
    });
  });
}

function named(events, method, name) {
  return events.filter((event) => event.method === method && event.name === name);
}

function assertProduct(params, { ids, items, name }) {
  if (!params || typeof params !== "object") throw new Error(`${name} missing params`);
  if (typeof params.content_name !== "string" || !params.content_name.trim()) {
    throw new Error(`${name} content_name ${JSON.stringify(params)}`);
  }
  if (params.content_type !== "product") throw new Error(`${name} content_type ${params.content_type}`);
  if (!Array.isArray(params.content_ids)) throw new Error(`${name} content_ids`);
  for (const id of ids) {
    if (!params.content_ids.includes(id)) throw new Error(`${name} ids ${JSON.stringify(params.content_ids)}`);
  }
  if (params.num_items !== items) throw new Error(`${name} num_items ${params.num_items}`);
  if (typeof params.value !== "number" || !Number.isFinite(params.value) || params.value <= 0) {
    throw new Error(`${name} value ${params.value}`);
  }
  if (params.currency !== "AUD") throw new Error(`${name} currency ${params.currency}`);
}

async function clickWithoutLeaving(locator) {
  await locator.evaluate((el) => {
    el.addEventListener("click", (event) => event.preventDefault(), { once: true });
    el.click();
  });
}

async function glassFunnel(page) {
  const consoleErrors = [];
  page.on("pageerror", (error) => consoleErrors.push(String(error)));
  page.on("dialog", (dialog) => dialog.dismiss());

  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "Design and price your fence or gate" }).waitFor();
  await page.evaluate(() => {
    window.__mails = [];
    if (window.qpLeads) window.qpLeads.openMailto = (url) => window.__mails.push(url);
  });

  let events = await pixels(page);
  if (named(events, "track", "PageView").length !== 1) {
    throw new Error(`PageView ${JSON.stringify(events)}`);
  }
  if (named(events, "track", "Lead").length !== 0) throw new Error("Lead fired on load");
  if (!events.some((event) => event.method === "init" && event.name === "4457980074442085")) {
    throw new Error(`pixel was not initialised ${JSON.stringify(events)}`);
  }

  await clickWithoutLeaving(page.getByRole("link", { name: "(08) 9511 4046" }).first());
  await clickWithoutLeaving(page.getByRole("link", { name: "admin@qpfencing.com.au" }));
  events = await pixels(page);
  const earlyContact = named(events, "track", "Contact");
  if (earlyContact.length !== 2) throw new Error(`header contact ${JSON.stringify(earlyContact)}`);
  if (earlyContact[0].params.content_name !== "Call us" || earlyContact[1].params.content_name !== "Email us") {
    throw new Error(`contact names ${JSON.stringify(earlyContact)}`);
  }

  await page.getByRole("button", { name: "Pool fencing" }).click();
  await page.getByRole("button", { name: "Frameless glass" }).click();
  await page.locator("#download-pdf").waitFor();
  events = await pixels(page);
  const viewed = named(events, "track", "ViewContent");
  if (viewed.length !== 1) throw new Error(`ViewContent ${JSON.stringify(viewed)}`);
  if (viewed[0].params.content_name !== "Frameless glass pool fencing") {
    throw new Error(`ViewContent name ${viewed[0].params.content_name}`);
  }
  if (viewed[0].params.content_type !== "product" || viewed[0].params.content_ids[0] !== "glass-pool") {
    throw new Error(`ViewContent params ${JSON.stringify(viewed[0].params)}`);
  }

  const beforeTyping = (await pixels(page)).length;
  await page.locator("#length-0").fill("12");
  if ((await pixels(page)).length !== beforeTyping) throw new Error("typing a size fired a pixel event");

  await page.getByRole("button", { name: "Share this design" }).click();
  await page.getByRole("button", { name: "Download PDF" }).click();
  await page.getByRole("button", { name: "Add to my project" }).click();
  await page.getByText("Added to my project.").waitFor();
  events = await pixels(page);
  if (named(events, "track", "Lead").length !== 0) throw new Error("Lead fired before the quote was sent");
  if (named(events, "track", "InitiateCheckout").length !== 0) throw new Error("checkout fired on the design screen");

  const shared = named(events, "trackCustom", "ShareDesign");
  const downloaded = named(events, "trackCustom", "DownloadQuote");
  const added = named(events, "track", "AddToCart");
  if (shared.length !== 1 || downloaded.length !== 1 || added.length !== 1) {
    throw new Error(`design events ${JSON.stringify({ shared, downloaded, added })}`);
  }
  for (const event of [...shared, ...downloaded, ...added]) {
    assertProduct(event.params, { ids: ["glass-pool"], items: 1, name: event.name });
  }
  if (downloaded[0].method !== "trackCustom") throw new Error("DownloadQuote used standard track");

  await page.getByRole("button", { name: "Request a quote" }).click();
  await page.getByRole("heading", { name: "Request a quote" }).waitFor();
  events = await pixels(page);
  let checkout = named(events, "track", "InitiateCheckout");
  if (checkout.length !== 1) throw new Error(`first checkout ${JSON.stringify(checkout)}`);
  assertProduct(checkout[0].params, { ids: ["glass-pool"], items: 1, name: "InitiateCheckout" });
  if (named(events, "track", "Lead").length !== 0) throw new Error("opening the quote form fired Lead");

  await page.getByRole("button", { name: "Copy summary" }).click();
  await clickWithoutLeaving(page.getByRole("link", { name: "Call us" }));
  events = await pixels(page);
  const copies = named(events, "trackCustom", "CopyQuoteSummary");
  if (copies.length !== 1) throw new Error(`copy ${JSON.stringify(copies)}`);
  assertProduct(copies[0].params, { ids: ["glass-pool"], items: 1, name: "CopyQuoteSummary" });
  const call = named(events, "track", "Contact").filter((event) => event.params.content_name === "Call us");
  if (call.length !== 2) throw new Error(`call contact ${JSON.stringify(named(events, "track", "Contact"))}`);
  if (named(events, "track", "Lead").length !== 0) throw new Error("copy or call fired Lead");

  await page.goBack();
  await page.getByRole("button", { name: "Request a quote" }).waitFor();
  events = await pixels(page);
  if (named(events, "track", "InitiateCheckout").length !== 1) {
    throw new Error("leaving the quote form fired checkout again");
  }
  if (named(events, "track", "ViewContent").length !== 2) {
    throw new Error(`ViewContent after return ${JSON.stringify(named(events, "track", "ViewContent"))}`);
  }

  await page.getByRole("button", { name: "Request a quote" }).click();
  await page.getByRole("heading", { name: "Request a quote" }).waitFor();
  events = await pixels(page);
  checkout = named(events, "track", "InitiateCheckout");
  if (checkout.length !== 2) throw new Error(`second entry ${JSON.stringify(checkout)}`);
  assertProduct(checkout[1].params, { ids: ["glass-pool"], items: 1, name: "InitiateCheckout again" });

  await page.locator("#name").fill("Ada Lovelace");
  await page.locator("#phone").fill("0400 111 222");
  await page.locator("#email").fill("ada@example.com");
  await page.locator("#suburb").fill("Mandurah");
  await page.getByRole("button", { name: "Send this design" }).click();
  await page.getByRole("heading", { name: /We've got it/ }).waitFor({ timeout: 10000 });
  events = await pixels(page);
  const leads = named(events, "track", "Lead");
  if (leads.length !== 1) throw new Error(`Lead ${JSON.stringify(leads)}`);
  if (leads[0].params.content_category !== "quote") throw new Error(`Lead params ${JSON.stringify(leads[0].params)}`);
  if (leads[0].params.currency !== "AUD" || typeof leads[0].params.value !== "number") {
    throw new Error(`Lead value ${JSON.stringify(leads[0].params)}`);
  }
  if (named(events, "trackCustom", "Lead").length !== 0) throw new Error("Lead was sent with trackCustom");

  await page.getByRole("button", { name: "Also email us a copy" }).click();
  events = await pixels(page);
  if (named(events, "track", "Lead").length !== 1) throw new Error("email copy fired another Lead");
  const emailed = named(events, "track", "Contact").filter((event) => event.params.content_name === "Also email us a copy");
  if (emailed.length !== 1) throw new Error(`also email ${JSON.stringify(named(events, "track", "Contact"))}`);
  const mails = await page.evaluate(() => window.__mails);
  if (!mails[0] || !mails[0].startsWith("mailto:admin@qpfencing.com.au")) {
    throw new Error(`mailto ${mails && mails[0]}`);
  }

  if (consoleErrors.length) throw new Error(consoleErrors.join("\n"));
  fs.mkdirSync(artifacts, { recursive: true });
  await page.screenshot({ path: path.join(artifacts, "pixel_funnel_thanks.png"), fullPage: true });
  return events;
}

async function configureGate(page) {
  const consoleErrors = [];
  page.on("pageerror", (error) => consoleErrors.push(String(error)));
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Gates", exact: true }).click();
  await page.getByRole("button", { name: "Swing", exact: true }).click();
  await page.getByRole("button", { name: "Single", exact: true }).click();
  await page.getByRole("button", { name: "Manual", exact: true }).click();
  await page.locator("#opening").waitFor();
  const before = await pixels(page);
  await page.locator("#opening").fill("2000");
  const afterType = await pixels(page);
  if (afterType.length !== before.length) throw new Error("gate width input fired a pixel event");
  await page.getByRole("button", { name: "Make it a double swing gate" }).click();
  const events = await pixels(page);
  const configured = named(events, "trackCustom", "ConfigureGate");
  if (configured.length !== 1) throw new Error(`ConfigureGate ${JSON.stringify(configured)}`);
  assertProduct(
    { ...configured[0].params, content_name: configured[0].params.content_name },
    { ids: ["swing-gate"], items: 1, name: "ConfigureGate" },
  );
  if (configured[0].params.configuration !== "Double swing gate") {
    throw new Error(`configuration ${JSON.stringify(configured[0].params)}`);
  }
  if (named(events, "track", "Lead").length !== 0) throw new Error("configuring a gate fired Lead");
  if (consoleErrors.length) throw new Error(consoleErrors.join("\n"));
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
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const page = await context.newPage();
  await blockAds(page);
  await page.route(/formspree\.io|supabase\.co/, async (route) => {
    const url = route.request().url();
    if (url.includes("formspree")) {
      await route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' });
      return;
    }
    await route.fulfill({ status: 201, body: "" });
  });
  const events = await glassFunnel(page);
  await context.close();

  const gateContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const gatePage = await gateContext.newPage();
  await blockAds(gatePage);
  await configureGate(gatePage);
  await gateContext.close();

  const report = {
    ok: true,
    events: events.map((event) => ({ method: event.method, name: event.name })),
  };
  fs.mkdirSync(artifacts, { recursive: true });
  fs.writeFileSync(path.join(artifacts, "pixel-funnel-report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (browser) await browser.close();
  server.kill();
}
