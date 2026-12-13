# DialDeploy

Call a Twilio phone number, describe the website you want, get texted the live URL mid-call via Twilio SMS, open it on your phone, and watch the live website morph over WebSockets as you keep talking.

Built for the **Twilio Voice AI Hackathon** (`Track 1: The Voice AI Agent`).

- **Repository:** https://github.com/ayodejierioluwa/dialdeploy
- **License:** MIT

## How It Works

1. **Inbound Call (`POST /twilio/voice`):** Verifies the `X-Twilio-Signature` header (`HMAC-SHA1`) and returns TwiML connecting the call to Twilio **ConversationRelay** (`wss://<host>/ws/twilio`) with `dtmfDetection="true"` and `interruptible="true"`.
2. **Real-Time Voice Compilation (`src/voice-compiler.js`):** Turns natural speech into strictly validated structured `SiteSpec` JSON across 5 editorial themes (`warm-cream`, `dark-espresso`, `sage-editorial`, `midnight-ink`, `crisp-white`). Works zero-key locally out of the box or with any OpenAI-compatible LLM (`LLM_API_KEY`). No raw HTML or script strings from speech ever touch the DOM.
3. **Mid-Call SMS + Live WebSocket Morphing (`src/twilio-relay.js`):** On the first turn, DialDeploy texts the live `/s/:slug` URL via Twilio SMS (or simulates the SMS banner locally when running without keys) and streams spoken responses back over ConversationRelay while pushing `site_update` frames to `/ws/site/:slug`.
4. **Barge-In, Silent Co-Pilot & Phone Keypad Controls:**
   - **Keypad `0` (Silent Client-Call Co-Pilot Mode):** Merge DialDeploy into a live 3-way client discovery call and press `0` to mute DialDeploy's voice so it never talks over your client. Casual banter is ignored while real business details, prices, themes, and edits silently update the live website in real time.
   - **Barge-in `interrupt`:** Aborts any in-flight generation turn via `AbortController` immediately when the caller speaks over the agent.
   - **Keypad `1`:** Re-texts the live site URL to the caller.
   - **Keypad `2`:** Cycles live across the 5 editorial themes.
   - **Keypad `9`:** Rolls the live site back to the previous version (`SiteStore` keeps up to 20 snapshots).

## Run Locally & Test

Requires Node >= 20 (tested on Node 25.8.1):

```bash
git clone https://github.com/ayodejierioluwa/dialdeploy.git
cd dialdeploy
npm install

# Run security, compiler, and WebSocket E2E tests
npm test

# Start the Studio and live site server
npm start
```

Open `http://127.0.0.1:8787/` and click **Start Live Call**. You can speak with the microphone or type prompts over the exact same `WS /ws/twilio` ConversationRelay JSON protocol.

## Connect a Real Twilio Number (2-Minute Setup)

1. Deploy this repo to **Render** (uses included `render.yaml` / `Dockerfile`) or any HTTPS Node host (`wss://` required by Twilio ConversationRelay).
2. Set environment variables (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, and optionally `LLM_API_KEY`).
3. In your Twilio Console -> Phone Numbers -> Active Numbers -> Voice Configuration (**A call comes in**): set **Webhook (`POST`)** to `https://<your-domain>/twilio/voice`.
4. Call your Twilio number and start building by voice.

