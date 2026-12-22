#!/usr/bin/env node

const DEFAULT_APP_URL = "https://www.selliboo.com.ng";
const UPDATE_ENDPOINT = "https://business-api.tiktok.com/open_api/v1.3/business/webhook/update/";
const LIST_ENDPOINT = "https://business-api.tiktok.com/open_api/v1.3/business/webhook/list/";

const appId = process.env.TIKTOK_BUSINESS_APP_ID?.trim() || "";
const appSecret = process.env.TIKTOK_BUSINESS_APP_SECRET?.trim() || "";

function redact(text) {
  if (!appSecret || !text) return String(text ?? "");
  return String(text).split(appSecret).join("[REDACTED]");
}

function defaultCallbackUrl() {
  const base = (process.env.APP_URL?.trim() || DEFAULT_APP_URL).replace(/\/+$/, "");
  return `${base}/api/webhooks/tiktok`;
}

function printUsage() {
  console.error("Usage: node scripts/tiktok-webhook.mjs <status | register [callback-url]>");
}

async function runStatus() {
  const url = new URL(LIST_ENDPOINT);
  url.searchParams.set("app_id", appId);
  url.searchParams.set("secret", appSecret);
  url.searchParams.set("event_type", "DIRECT_MESSAGE");

  const res = await fetch(url.toString(), { method: "GET" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.code !== 0) {
    console.error(
      `Failed to query TikTok DIRECT_MESSAGE webhook (HTTP ${res.status}): ${redact(json.message || "unknown error")}`,
    );
    process.exit(1);
  }

  const direct = json.data?.callback_url?.trim() || json.data?.webhook_url?.trim() || "";
  const listItem = Array.isArray(json.data?.list)
    ? json.data.list.find(
        (item) => !item?.event_type || String(item.event_type).toUpperCase() === "DIRECT_MESSAGE",
      )
    : undefined;
  const callbackUrl =
    direct || listItem?.callback_url?.trim() || listItem?.webhook_url?.trim() || "";

  if (callbackUrl) {
    console.log(`DIRECT_MESSAGE webhook registered: ${callbackUrl}`);
  } else {
    console.log("DIRECT_MESSAGE webhook is not registered.");
  }
}

async function runRegister(rawUrl) {
  const callbackUrl = (rawUrl?.trim() || defaultCallbackUrl()).replace(/\/+$/, "");
  let parsed;
  try {
    parsed = new URL(callbackUrl);
  } catch {
    console.error(`Invalid callback URL: ${callbackUrl}`);
    process.exit(1);
  }
  if (parsed.protocol !== "https:") {
    console.error(`Callback URL must use https:// (got ${parsed.protocol})`);
    process.exit(1);
  }

  const res = await fetch(UPDATE_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      app_id: appId,
      secret: appSecret,
      event_type: "DIRECT_MESSAGE",
      callback_url: callbackUrl,
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.code !== 0) {
    console.error(
      `Failed to register TikTok DIRECT_MESSAGE webhook (HTTP ${res.status}): ${redact(json.message || "unknown error")}`,
    );
    process.exit(1);
  }

  console.log(`DIRECT_MESSAGE webhook registered: ${callbackUrl}`);
}

async function main() {
  const command = (process.argv[2] || "").trim().toLowerCase();
  if (command !== "status" && command !== "register") {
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
    if (command === "status") {
      await runStatus();
    } else {
      await runRegister(process.argv[3]);
    }
  } catch (err) {
    console.error(`Request failed: ${redact(err instanceof Error ? err.message : err)}`);
    process.exit(1);
  }
}

main();
