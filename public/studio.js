/**
 * DialDeploy Studio Controller.
 * Connects to /ws/twilio using the exact Twilio ConversationRelay JSON protocol
 * and observes /ws/studio for live SMS dispatches and site morph previews.
 */

const SAMPLE_PROMPTS = [
  "Build a clean booking site for Kemi's Artisan Bakery in Lagos, warm cream theme, sourdough and croissants, WhatsApp order button",
  "Switch to dark espresso and add a $12 cinnamon brioche",
  "Change the headline to Baked Fresh Daily in Lagos",
  "Undo",
];

const el = (id) => document.getElementById(id);

function clearNode(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function makeKvBox(label, value, mono = false) {
  const box = document.createElement("div");
  box.className = "kv-box";
  const lbl = document.createElement("span");
  lbl.className = "kv-label";
  lbl.textContent = label;
  const val = document.createElement("div");
  if (mono) val.className = "mono";
  val.textContent = value;
  box.append(lbl, val);
  return box;
}

class Modal {
  constructor() {
    this.backdrop = el("modalBackdrop");
    this.title = el("modalTitle");
    this.body = el("modalBody");
    this.footer = el("modalFooter");
    el("modalCloseBtn").addEventListener("click", () => this.close());
  }

  open({ title, renderBody, onClose = null }) {
    this.title.textContent = title;
    clearNode(this.body);
    clearNode(this.footer);
    renderBody(this.body);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "btn btn-ink";
    closeBtn.textContent = "Done";
    closeBtn.addEventListener("click", () => {
      if (onClose) onClose();
      this.close();
    });
    this.footer.appendChild(closeBtn);
    this.backdrop.classList.remove("hidden");
  }

  close() {
    this.backdrop.classList.add("hidden");
  }
}

const modal = new Modal();

let twilioWs = null;
let studioWs = null;
let currentSlug = null;
let replyBuffer = "";

function setPreviewSite(site) {
  if (!site) return;
  const empty = el("previewEmpty");
  const frame = el("previewFrame");
  const targetUrl = `/s/${encodeURIComponent(site.slug)}`;

  el("previewUrlLabel").textContent = `${window.location.origin}${targetUrl}`;
  el("previewVersionLabel").textContent = `${site.theme} · v${site.version}`;
  empty.classList.add("hidden");
  frame.classList.remove("hidden");

  if (currentSlug !== site.slug) {
    currentSlug = site.slug;
    frame.src = targetUrl;
  }
}

function sendPromptOverTwilioWs(text) {
  const utterance = String(text || "").trim();
  if (!utterance || !twilioWs || twilioWs.readyState !== 1) return;
  replyBuffer = "";
  twilioWs.send(
    JSON.stringify({
      type: "prompt",
      voicePrompt: utterance,
      lang: "en-US",
      last: true,
    }),
  );
}

function sendDtmfOverTwilioWs(digit) {
  if (!twilioWs || twilioWs.readyState !== 1) return;
  replyBuffer = "";
  twilioWs.send(JSON.stringify({ type: "dtmf", digit: String(digit) }));
}

function startCall() {
  if (twilioWs && twilioWs.readyState === 1) return;
  const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
  twilioWs = new WebSocket(`${wsProto}//${window.location.host}/ws/twilio`);

  twilioWs.addEventListener("open", () => {
    twilioWs.send(
      JSON.stringify({
        type: "setup",
        callSid: `browser_${Date.now().toString(36)}`,
        from: "+15550199-browser",
        to: "+15550100",
        customParameters: currentSlug ? { slug: currentSlug } : {},
      }),
    );
    el("callIdleView").classList.add("hidden");
    el("callActiveView").classList.remove("hidden");
    el("callStatusText").textContent = "ConversationRelay live · Speak or send a turn";
  });

  twilioWs.addEventListener("message", (evt) => {
    let msg;
    try {
      msg = JSON.parse(evt.data);
    } catch {
      return;
    }
    if (msg.type === "text") {
      replyBuffer += msg.token || "";
      const line = el("spokenLine");
      line.textContent = `Agent (spoken): "${replyBuffer}"`;
      line.classList.remove("hidden");
    }
  });

  twilioWs.addEventListener("close", () => {
    el("callActiveView").classList.add("hidden");
    el("callIdleView").classList.remove("hidden");
    twilioWs = null;
  });
}

function endCall() {
  if (twilioWs) {
    twilioWs.close();
  }
}

function connectStudioObserver() {
  const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
  studioWs = new WebSocket(`${wsProto}//${window.location.host}/ws/studio`);

  studioWs.addEventListener("message", (evt) => {
    let msg;
    try {
      msg = JSON.parse(evt.data);
    } catch {
      return;
    }
    if (msg.type === "studio_sync" && Array.isArray(msg.sites) && msg.sites.length > 0) {
      setPreviewSite(msg.sites[0]);
    } else if (msg.type === "site_update") {
      setPreviewSite(msg.site);
    } else if (msg.type === "sms_sent") {
      const banner = el("smsBanner");
      const modeTag = msg.mode === "twilio" ? "Sent via Twilio SMS" : "Mid-call SMS preview (simulated locally)";
      el("smsText").textContent = `${modeTag}: "${msg.body}"`;
      const link = el("smsOpenLink");
      link.href = `/s/${encodeURIComponent(msg.slug)}`;
      banner.classList.remove("hidden");
    } else if (msg.type === "call_interrupted") {
      const line = el("spokenLine");
      line.textContent = "Caller barged in — active ConversationRelay stream aborted immediately.";
      line.classList.remove("hidden");
    } else if (msg.type === "copilot_mode") {
      const btn0 = el("btnDtmf0");
      if (msg.silentMode) {
        btn0.className = "btn btn-emerald btn-sm";
        btn0.textContent = "Silent Co-Pilot: ON";
        el("callStatusText").textContent = "Silent Co-Pilot ON · Listening quietly to client call";
      } else {
        btn0.className = "btn btn-secondary btn-sm";
        btn0.textContent = "Keypad 0 · Silent Co-Pilot";
        el("callStatusText").textContent = "ConversationRelay live · Speak or send a turn";
      }
    } else if (msg.type === "voice_ignored") {
      const line = el("spokenLine");
      line.textContent = `Silent Co-Pilot ignored small talk: "${msg.text}" (site unchanged).`;
      line.classList.remove("hidden");
    }
  });
}

function setupMicButton() {
  const btn = el("btnMic");
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    btn.classList.add("hidden");
    return;
  }

  let rec = null;
  btn.addEventListener("click", () => {
    if (rec) {
      rec.stop();
      rec = null;
      btn.textContent = "Mic";
      return;
    }
    rec = new SpeechRec();
    rec.lang = "en-US";
    rec.interimResults = false;
    btn.textContent = "Listening…";
    rec.onresult = (e) => {
      const transcript = e.results?.[0]?.[0]?.transcript || "";
      if (transcript) {
        el("voiceInput").value = transcript;
        sendPromptOverTwilioWs(transcript);
      }
    };
    rec.onend = () => {
      rec = null;
      btn.textContent = "Mic";
    };
    rec.start();
  });
}

async function openTwilioSetupModal() {
  const healthRes = await fetch("/api/health").then((r) => r.json()).catch(() => ({}));
  const origin = window.location.origin;
  const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";

  modal.open({
    title: "Twilio ConversationRelay & Deploy Setup",
    renderBody: (body) => {
      body.append(
        makeKvBox(
          "1. Voice Webhook URL (A Call Comes In -> POST)",
          `${origin}/twilio/voice`,
          true,
        ),
        makeKvBox(
          "2. ConversationRelay WebSocket Endpoint",
          `${wsProto}//${window.location.host}/ws/twilio`,
          true,
        ),
        makeKvBox(
          "3. Environment Status",
          `Twilio SMS & Webhook Auth: ${healthRes.twilioConfigured ? "Configured (" + healthRes.twilioPhoneNumber + ")" : "Local Simulator Mode (set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER on Render)"}\nVoice Compiler: ${healthRes.llmConfigured ? "Live OpenAI-compatible LLM" : "Zero-Key Local Voice Compiler"}`,
          true,
        ),
        makeKvBox(
          "4. Live Phone Keypad (DTMF) Shortcuts",
          "Press 0 during call -> Toggle Silent Client-Call Co-Pilot Mode (never speaks over client, ignores small talk)\nPress 1 during call -> Re-text live site link via SMS\nPress 2 during call -> Cycle across 5 editorial themes live\nPress 9 during call -> Undo last voice change",
          true,
        ),
      );
    },
  });
}

async function openSitesModal() {
  const data = await fetch("/api/sites").then((r) => r.json()).catch(() => ({ sites: [] }));
  modal.open({
    title: `Created Sites (${data.sites.length})`,
    renderBody: (body) => {
      if (!data.sites.length) {
        body.appendChild(makeKvBox("Empty", "Start a live call and describe a site to publish your first URL."));
        return;
      }
      for (const site of data.sites) {
        const box = makeKvBox(`${site.brandName} · ${site.theme} · v${site.version}`, `${window.location.origin}/s/${site.slug}`, true);
        box.style.cursor = "pointer";
        box.addEventListener("click", () => {
          setPreviewSite(site);
          modal.close();
        });
        body.appendChild(box);
      }
    },
  });
}

async function init() {
  const health = await fetch("/api/health").then((r) => r.json()).catch(() => ({}));
  if (health.twilioConfigured && health.twilioPhoneNumber) {
    el("twilioNumberSubtitle").textContent =
      `Call ${health.twilioPhoneNumber} from your phone or click Start Live Call below to build & morph websites live.`;
  }

  const chipsWrap = el("promptChips");
  clearNode(chipsWrap);
  for (const sample of SAMPLE_PROMPTS) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip-btn";
    chip.textContent = sample;
    chip.addEventListener("click", () => {
      el("voiceInput").value = sample;
      sendPromptOverTwilioWs(sample);
    });
    chipsWrap.appendChild(chip);
  }

  connectStudioObserver();
  setupMicButton();

  el("btnStartCall").addEventListener("click", startCall);
  el("btnEndCall").addEventListener("click", endCall);
  el("btnDtmf0").addEventListener("click", () => sendDtmfOverTwilioWs("0"));
  el("btnDtmf1").addEventListener("click", () => sendDtmfOverTwilioWs("1"));
  el("btnDtmf2").addEventListener("click", () => sendDtmfOverTwilioWs("2"));
  el("btnDtmf9").addEventListener("click", () => sendDtmfOverTwilioWs("9"));
  el("btnInterrupt").addEventListener("click", () => {
    if (twilioWs && twilioWs.readyState === 1) {
      twilioWs.send(JSON.stringify({ type: "interrupt", utteranceUntilInterrupt: replyBuffer }));
    }
  });

  el("voiceForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = el("voiceInput").value.trim();
    if (!text) return;
    el("voiceInput").value = "";
    sendPromptOverTwilioWs(text);
  });

  el("btnTwilioSetup").addEventListener("click", openTwilioSetupModal);
  el("btnSitesModal").addEventListener("click", openSitesModal);
}

init();
