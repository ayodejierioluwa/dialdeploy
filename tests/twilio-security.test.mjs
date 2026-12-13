import test from "node:test";
import assert from "node:assert/strict";

import {
  buildConversationRelayTwiml,
  computeTwilioSignature,
  escapeXml,
  verifyTwilioRequest,
} from "../src/twilio-security.js";

test("verifies valid Twilio HMAC-SHA1 signature and rejects tampered payloads", () => {
  const authToken = "twilio_test_secret_token";
  const url = "https://dialdeploy.onrender.com/twilio/voice";
  const params = {
    CallSid: "CA12345",
    From: "+15551112222",
    To: "+15553334444",
    CallStatus: "ringing",
  };

  const validSig = computeTwilioSignature(authToken, url, params);
  const ok = verifyTwilioRequest({
    authToken,
    url,
    params,
    signatureHeader: validSig,
  });
  assert.equal(ok.verified, true);

  const tampered = verifyTwilioRequest({
    authToken,
    url,
    params: { ...params, From: "+15559990000" },
    signatureHeader: validSig,
  });
  assert.equal(tampered.verified, false);

  const missing = verifyTwilioRequest({
    authToken,
    url,
    params,
    signatureHeader: "",
  });
  assert.equal(missing.verified, false);
});

test("escapes XML special chars and emits valid ConversationRelay TwiML", () => {
  assert.equal(escapeXml(`a&b<c>"d"'e'`), "a&amp;b&lt;c&gt;&quot;d&quot;&apos;e&apos;");
  const twiml = buildConversationRelayTwiml({
    wsUrl: "wss://dialdeploy.onrender.com/ws/twilio?foo=1&bar=2",
    welcomeGreeting: `Hello "builder" & <friend>`,
  });
  assert.match(twiml, /<ConversationRelay /);
  assert.match(twiml, /url="wss:\/\/dialdeploy\.onrender\.com\/ws\/twilio\?foo=1&amp;bar=2"/);
  assert.match(twiml, /welcomeGreeting="Hello &quot;builder&quot; &amp; &lt;friend&gt;"/);
  assert.match(twiml, /dtmfDetection="true"/);
});

