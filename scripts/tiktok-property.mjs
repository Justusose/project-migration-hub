#!/usr/bin/env node

const DEFAULT_DOMAIN = "selliboo.com.ng";
const LIST_ENDPOINT = "https://business-api.tiktok.com/open_api/v1.3/business/property/list/";
const ADD_ENDPOINT = "https://business-api.tiktok.com/open_api/v1.3/business/property/add/";
const VERIFY_ENDPOINT = "https://business-api.tiktok.com/open_api/v1.3/business/property/verify/";

const STATUS_LABELS = {
  0: "Pending",
  1: "Verified",
  2: "Failed",
};

const appId = process.env.TIKTOK_BUSINESS_APP_ID?.trim() || "";
const appSecret = process.env.TIKTOK_BUSINESS_APP_SECRET?.trim() || "";

function redact(text) {
  if (!appSecret || !text) return String(text ?? "");
  return String(text).split(appSecret).join("[REDACTED]");
}

function normalizeDomain(raw) {
  const trimmed = (raw || DEFAULT_DOMAIN).trim();
  if (!trimmed) return DEFAULT_DOMAIN;
  try {
    if (trimmed.includes("://")) {
      return new URL(trimmed).hostname.replace(/^www\./i, "");
    }
  } catch {
    // Fall through to plain string cleanup
  }
  return trimmed
    .replace(/\/.*$/, "")
    .replace(/^www\./i, "")
    .trim();
}

function printUsage() {
  console.error("Usage: node scripts/tiktok-property.mjs <list | add [domain] | verify [domain]>");
}

function formatStatus(status) {
  if (typeof status === "number" && status in STATUS_LABELS) {
    return `${STATUS_LABELS[status]} (${status})`;
  }
  return String(status ?? "unknown");
}

async function runList() {
  const url = new URL(LIST_ENDPOINT);
  url.searchParams.set("app_id", appId);
  url.searchParams.set("secret", appSecret);

  const res = await fetch(url.toString(), { method: "GET" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.code !== 0) {
    console.error(
      `Failed to list TikTok URL properties (HTTP ${res.status}): ${redact(json.message || "unknown error")}`,
    );
    process.exit(1);
  }

  const properties = Array.isArray(json.data?.url_property_info_list)
    ? json.data.url_property_info_list
    : Array.isArray(json.data?.url_properties)
      ? json.data.url_properties
      : Array.isArray(json.data?.list)
        ? json.data.list
        : Array.isArray(json.data)
          ? json.data
          : [];

  if (properties.length === 0) {
    console.log("No URL properties registered on this TikTok Business app.");
    return;
  }

  for (const prop of properties) {
    const meta = prop?.url_property_meta || prop || {};
    const target = meta.url || meta.domain || prop?.url || "(unknown)";
    const status = formatStatus(prop?.property_status ?? meta?.property_status);
    const signature = prop?.signature || prop?.verify_code || prop?.verification_code || "";
    console.log(`- ${target} | status: ${status}${signature ? ` | TXT: ${signature}` : ""}`);
  }
}

async function runAdd(rawDomain) {
  const domain = normalizeDomain(rawDomain);
  const res = await fetch(ADD_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      app_id: appId,
      secret: appSecret,
      url_property_meta: {
        property_type: 1,
        url: domain,
      },
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.code !== 0) {
    console.error(
      `Failed to add domain "${domain}" (HTTP ${res.status}): ${redact(json.message || "unknown error")}`,
    );
    process.exit(1);
  }

  const data = json.data || {};
  const signature =
    data.signature ||
    data.verify_code ||
    data.verification_code ||
    data.url_property_meta?.signature ||
    "";

  console.log(`Added domain property: ${domain}`);
  console.log(`Status: ${formatStatus(data.property_status)}`);
  if (signature) {
    console.log(`\nAdd this DNS TXT record at your domain registrar for ${domain} (host: @):`);
    console.log(signature);
    console.log(`\nOnce DNS propagates, run: node scripts/tiktok-property.mjs verify ${domain}`);
  } else {
    console.log(
      redact(JSON.stringify(data, null, 2)),
    );
  }
}

async function runVerify(rawDomain) {
  const domain = normalizeDomain(rawDomain);
  const res = await fetch(VERIFY_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      app_id: appId,
      secret: appSecret,
      url_property_meta: {
        property_type: 1,
        url: domain,
      },
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.code !== 0) {
    console.error(
      `Failed to verify domain "${domain}" (HTTP ${res.status}): ${redact(json.message || "unknown error")}`,
    );
    process.exit(1);
  }

  const data = json.data || {};
  const status = data.property_status;
  console.log(`Domain "${domain}" verification status: ${formatStatus(status)}`);
  if (status !== 1) {
    console.log(
      "If it is still Pending or Failed, wait for the DNS TXT record to propagate and re-run verify.",
    );
  }
}

async function main() {
  const command = (process.argv[2] || "").trim().toLowerCase();
  if (command !== "list" && command !== "add" && command !== "verify") {
    printUsage();
    process.exit(1);
  }

  if (!appId || !appSecret) {
    console.error(
      "Missing TIKTOK_BUSINESS_APP_ID or TIKTOK_BUSINESS_APP_SECRET in the environment.",
    );
    process.exit(1);
  }

  try {
    if (command === "list") {
      await runList();
    } else if (command === "add") {
      await runAdd(process.argv[3]);
    } else {
      await runVerify(process.argv[3]);
    }
  } catch (err) {
    console.error(`Request failed: ${redact(err instanceof Error ? err.message : err)}`);
    process.exit(1);
  }
}

main();
