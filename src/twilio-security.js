/**
 * Twilio webhook security (HMAC-SHA1 signature verification) and safe TwiML generation.
 */

import crypto from "node:crypto";

export function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function computeTwilioSignature(authToken, url, params = {}) {
  const sortedKeys = Object.keys(params || {}).sort();
  let data = String(url);
  for (const key of sortedKeys) {
    const val = params[key];
    data += key + String(val ?? "");
  }
  return crypto.createHmac("sha1", String(authToken)).update(data, "utf8").digest("base64");
}

export function verifyTwilioRequest({ authToken, url, params, signatureHeader }) {
  if (!authToken) {
    return { verified: true, skipped: true, reason: "No TWILIO_AUTH_TOKEN configured." };
  }
  if (!signatureHeader || typeof signatureHeader !== "string") {
    return { verified: false, skipped: false, reason: "Missing X-Twilio-Signature header." };
  }

  const expected = computeTwilioSignature(authToken, url, params);
  const actualBuf = Buffer.from(signatureHeader.trim(), "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");

  if (actualBuf.length !== expectedBuf.length) {
    return { verified: false, skipped: false, reason: "Signature length mismatch." };
  }

  const match = crypto.timingSafeEqual(actualBuf, expectedBuf);
  return {
    verified: match,
    skipped: false,
    reason: match ? "Twilio signature verified." : "Twilio signature mismatch.",
  };
}

export function buildConversationRelayTwiml({
  wsUrl,
  welcomeGreeting = "Hi! Welcome to DialDeploy. Tell me about the website you want to build and watch live.",
  voice = "en-US-Journey-O",
  ttsProvider = "Google",
}) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<Response>",
    "  <Connect>",
    `    <ConversationRelay url="${escapeXml(wsUrl)}" welcomeGreeting="${escapeXml(welcomeGreeting)}" voice="${escapeXml(voice)}" ttsProvider="${escapeXml(ttsProvider)}" dtmfDetection="true" interruptible="true" />`,
    "  </Connect>",
    "</Response>",
  ].join("\n");
}

