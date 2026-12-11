import { chromium } from "playwright";
import { createHash } from "node:crypto";

const BASE = "https://jasoncoker010101-cmd.github.io/got-schedule-tracker/";
const ORIGIN = new URL(BASE).origin;
const MAX_PAGES = 45;
const startedAt = new Date().toISOString();
const issues = new Map();
const pages = new Set();
const queue = [BASE];

function addIssue(category, severity, title, pageUrl, details, evidence = {}) {
  const key = [category, new URL(pageUrl).pathname, evidence.target || evidence.resource || title].join("|");
  const fingerprint = createHash("sha256").update(key).digest("hex");
  if (!issues.has(fingerprint)) issues.set(fingerprint, {
    fingerprint, category, severity, title, page_url: pageUrl,
    details: String(details).slice(0, 1800), evidence
  });
}

function isInternalPage(value) {
  try {
    const u = new URL(value, BASE);
    return u.origin === ORIGIN && !u.hash && !/\.(?:png|jpe?g|gif|svg|webp|ico|css|js|json|pdf|zip|woff2?)$/i.test(u.pathname);
  } catch { return false; }
}

const browser = await chromium.launch({ headless: true });
try {
  while (queue.length && pages.size < MAX_PAGES) {
    const target = queue.shift();
    const normalized = new URL(target);
    normalized.hash = "";
    const url = normalized.href;
    if (pages.has(url)) continue;
    pages.add(url);

    const page = await browser.newPage({ viewport: { width: 1365, height: 900 } });
    page.on("pageerror", error => addIssue("javascript", "error", "Uncaught page JavaScript error", url, error.message, { message: error.message }));
    page.on("console", message => {
      if (message.type() !== "error") return;
      const loc = message.location()?.url || "";
      if (!loc || loc.startsWith(ORIGIN)) addIssue("console", "warning", "Browser console error", url, message.text(), { source: loc });
    });
    page.on("requestfailed", request => {
      const reqUrl = request.url();
      if (reqUrl.startsWith(ORIGIN)) addIssue("network", "error", "Same-site request failed", url, request.failure()?.errorText || "Request failed", { resource: reqUrl });
    });
    page.on("response", response => {
      const responseUrl = response.url();
      if (responseUrl.startsWith(ORIGIN) && response.status() >= 400) {
        addIssue("http", response.status() >= 500 ? "error" : "warning",
          "Same-site resource returned HTTP " + response.status(), url,
          response.status() + " " + response.statusText(), { resource: responseUrl, status: response.status() });
      }
    });

    try {
      const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 18000 });
      if (!response || !response.ok()) {
        addIssue("page", "error", "Page failed to load", url,
          response ? "HTTP " + response.status() : "No HTTP response", { status: response?.status() || 0 });
      }
      await page.waitForTimeout(700);

      const result = await page.evaluate(() => {
        const anchors = [...document.querySelectorAll("a[href]")].map(a => ({
          href: a.href, raw: a.getAttribute("href"), text: (a.innerText || a.getAttribute("aria-label") || a.title || "").trim()
        }));
        const emptyLinks = anchors.filter(a => !a.raw || a.raw === "#" || /^javascript:/i.test(a.raw));
        const unnamedButtons = [...document.querySelectorAll("button")].filter(b =>
          !((b.innerText || "").trim() || b.getAttribute("aria-label") || b.title)
        ).length;
        const duplicateIds = [...document.querySelectorAll("[id]")].map(e => e.id)
          .filter((id, i, all) => all.indexOf(id) !== i);
        return { anchors, emptyLinks, unnamedButtons, duplicateIds: [...new Set(duplicateIds)] };
      });

      for (const item of result.anchors) {
        if (isInternalPage(item.href)) {
          const u = new URL(item.href);
          u.hash = "";
          if (!pages.has(u.href) && queue.length + pages.size < MAX_PAGES) queue.push(u.href);
        }
      }
      for (const item of result.emptyLinks) {
        addIssue("link", "warning", "Link has no usable destination", url,
          "An anchor has an empty, #, or javascript: destination.", { target: item.raw || "(empty)", label: item.text });
      }
      if (result.unnamedButtons) addIssue("accessibility", "warning", "Buttons without accessible names", url,
        result.unnamedButtons + " button(s) have no visible text, aria-label, or title.");
      if (result.duplicateIds.length) addIssue("html", "warning", "Duplicate HTML IDs", url,
        result.duplicateIds.slice(0, 20).join(", "), { ids: result.duplicateIds.slice(0, 20) });
    } catch (error) {
      addIssue("page", "error", "Page navigation failed", url, error.message);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}

const report = {
  started_at: startedAt, completed_at: new Date().toISOString(),
  pages_checked: pages.size, issue_count: issues.size,
  issues: [...issues.values()]
};
await import("node:fs/promises").then(fs => fs.writeFile("site-doctor-report.json", JSON.stringify(report, null, 2)));

const supabaseUrl = process.env.SUPABASE_URL || "";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const ingestKey = process.env.SITE_DOCTOR_INGEST_KEY || "";
if (!supabaseUrl || !serviceKey) {
  console.log("Scan completed; database logging skipped because SUPABASE_SERVICE_ROLE_KEY is not configured.");
  console.log(JSON.stringify({ pages_checked: pages.size, issue_count: issues.size }));
  process.exit(0);
}
const headers = { apikey: serviceKey, Authorization: "Bearer " + serviceKey, "Content-Type": "application/json" };
async function rest(path, options = {}) {
  const response = await fetch(supabaseUrl + "/rest/v1/" + path, { ...options, headers: { ...headers, ...(options.headers || {}) } });
  if (!response.ok) throw new Error("Supabase write failed (" + response.status + "): " + (await response.text()).slice(0, 500));
  return response;
}
const runResponse = await rest("site_doctor_runs", {
  method: "POST", headers: { Prefer: "return=representation" },
  body: JSON.stringify({ started_at: startedAt, status: "running" })
});
const runRows = await runResponse.json();
const runId = runRows?.[0]?.id;
for (let i = 0; i < report.issues.length; i += 50) {
  const batch = report.issues.slice(i, i + 50).map(issue => ({ ...issue, last_seen: report.completed_at }));
  if (batch.length) await rest("site_doctor_issues?on_conflict=fingerprint", {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(batch)
  });
}
if (runId) await rest("site_doctor_runs?id=eq." + encodeURIComponent(runId), {
  method: "PATCH", body: JSON.stringify({
    completed_at: report.completed_at, status: "completed", pages_checked: pages.size,
    issue_count: issues.size, summary: { categories: [...new Set([...issues.values()].map(x => x.category))] }
  })
});
if (ingestKey) {
  const aiResponse = await fetch(supabaseUrl + "/functions/v1/site-doctor-ai", {
    method: "POST", headers: { "Content-Type": "application/json", "x-site-doctor-key": ingestKey }, body: "{}"
  });
  console.log("AI triage:", aiResponse.status, (await aiResponse.text()).slice(0, 700));
} else {
  console.log("AI triage skipped: SITE_DOCTOR_INGEST_KEY is not configured.");
}
console.log("Site Doctor scan complete:", pages.size, "pages,", issues.size, "unique findings.");
