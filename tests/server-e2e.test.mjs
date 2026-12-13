import test from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";

import { createDialDeployServer } from "../src/server.js";
import { computeTwilioSignature } from "../src/twilio-security.js";

function waitForMessage(ws, predicate, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for WebSocket message")), timeoutMs);
    const handler = (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off("message", handler);
        resolve(msg);
      }
    };
    ws.on("message", handler);
  });
}

test("E2E: signed Twilio webhook -> ConversationRelay prompt -> SMS -> live morph -> interrupt -> DTMF undo", async () => {
  const authToken = "test_twilio_auth_token_123";
  const srv = await createDialDeployServer({
    host: "127.0.0.1",
    port: 0,
    dataFile: null,
    twilioConfig: {
      accountSid: "",
      authToken,
      phoneNumber: "+15550009999",
    },
  });

  try {
    // 1. Verify /twilio/voice enforces Twilio signature (fail closed on missing, 200 TwiML on valid)
    const voiceUrl = `${srv.baseUrl}/twilio/voice`;
    const formParams = { CallSid: "CA_E2E_1", From: "+15551234567", To: "+15550009999" };
    const body = new URLSearchParams(formParams).toString();

    const badRes = await fetch(voiceUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": "invalid" },
      body,
    });
    assert.equal(badRes.status, 403);

    const validSig = computeTwilioSignature(authToken, voiceUrl, formParams);
    const okRes = await fetch(voiceUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": validSig },
      body,
    });
    assert.equal(okRes.status, 200);
    const twiml = await okRes.text();
    assert.match(twiml, /<ConversationRelay /);

    // 2. Connect Studio observer + ConversationRelay client over real WebSockets
    const studioWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/studio`);
    await new Promise((r) => studioWs.once("open", r));

    const twilioWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/twilio`);
    await new Promise((r) => twilioWs.once("open", r));

    twilioWs.send(
      JSON.stringify({
        type: "setup",
        callSid: "CA_E2E_1",
        from: "+15551234567",
        to: "+15550009999",
      }),
    );

    // 3. First voice prompt creates site and emits SMS link mid-call
    const smsPromise = waitForMessage(studioWs, (m) => m.type === "sms_sent");
    const lastTokenPromise = waitForMessage(twilioWs, (m) => m.type === "text" && m.last === true);

    twilioWs.send(
      JSON.stringify({
        type: "prompt",
        voicePrompt: "Build a site for Kemi's Artisan Bakery in Lagos, warm cream theme, WhatsApp order button",
        last: true,
      }),
    );

    const smsEvent = await smsPromise;
    await lastTokenPromise;
    assert.equal(smsEvent.slug, "kemis-artisan-bakery");
    assert.match(smsEvent.liveUrl, /\/s\/kemis-artisan-bakery$/);

    // 4. Live site viewer connects to /ws/site/:slug and receives snapshot + real-time morph
    const siteWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/site/kemis-artisan-bakery`);
    const snapshot = await waitForMessage(siteWs, (m) => m.type === "site_snapshot");
    assert.equal(snapshot.site.theme, "warm-cream");

    const morphPromise = waitForMessage(siteWs, (m) => m.type === "site_update");
    twilioWs.send(
      JSON.stringify({
        type: "prompt",
        voicePrompt: "Switch to dark espresso and add a $12 cinnamon brioche",
        last: true,
      }),
    );
    const morphMsg = await morphPromise;
    assert.equal(morphMsg.site.theme, "dark-espresso");
    assert.equal(morphMsg.site.items[0].name, "Cinnamon Brioche");
    assert.equal(morphMsg.site.version, 2);

    // 5. DTMF 9 undoes live in viewer socket, and interrupt event logs cleanly
    const undoPromise = waitForMessage(siteWs, (m) => m.type === "site_update" && m.site.theme === "warm-cream");
    twilioWs.send(JSON.stringify({ type: "dtmf", digit: "9" }));
    const undoMsg = await undoPromise;
    assert.equal(undoMsg.site.theme, "warm-cream");

    const intPromise = waitForMessage(studioWs, (m) => m.type === "call_interrupted");
    twilioWs.send(JSON.stringify({ type: "interrupt", utteranceUntilInterrupt: "Wait actually" }));
    await intPromise;

    siteWs.close();
    twilioWs.close();
    studioWs.close();
  } finally {
    await srv.close();
  }
});

