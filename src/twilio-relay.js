/**
 * Twilio ConversationRelay WebSocket session manager & real-time room broadcaster.
 *
 * Outbound messages on /ws/twilio strictly use ConversationRelay's native wire format
 * (`{type: "text", token, last}`), while /ws/site/:slug and /ws/studio receive rich
 * real-time site_update, sms_sent, and call_interrupted events.
 */

import { compileVoiceUtterance, THEMES } from "./voice-compiler.js";

function splitIntoSpeechChunks(text) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  if (words.length <= 4) return words.length ? [words.join(" ")] : [""];
  const chunks = [];
  for (let i = 0; i < words.length; i += 4) {
    const slice = words.slice(i, i + 4).join(" ");
    chunks.push(i + 4 < words.length ? `${slice} ` : slice);
  }
  return chunks;
}

export class ConversationRelayManager {
  constructor({ store, publicBaseUrl = "http://127.0.0.1:8787", twilioConfig = {}, llmConfig = {}, fetchFn = globalThis.fetch }) {
    this.store = store;
    this.publicBaseUrl = publicBaseUrl.replace(/\/+$/, "");
    this.twilioConfig = twilioConfig;
    this.llmConfig = llmConfig;
    this.fetchFn = fetchFn;

    this.siteSubscribers = new Map(); // slug -> Set<WebSocket>
    this.studioSubscribers = new Set(); // Set<WebSocket>
    this.sessions = new Map(); // ws -> session
  }

  resolvePublicBase(reqHost = null) {
    if (this.publicBaseUrl) return this.publicBaseUrl;
    if (reqHost) return `http://${reqHost}`;
    return "http://127.0.0.1:8787";
  }

  addSiteSubscriber(slug, ws) {
    if (!this.siteSubscribers.has(slug)) {
      this.siteSubscribers.set(slug, new Set());
    }
    this.siteSubscribers.get(slug).add(ws);
    const current = this.store.getSite(slug);
    if (current) {
      this.sendJson(ws, { type: "site_snapshot", site: current });
    }
  }

  removeSiteSubscriber(slug, ws) {
    const set = this.siteSubscribers.get(slug);
    if (set) {
      set.delete(ws);
      if (set.size === 0) this.siteSubscribers.delete(slug);
    }
  }

  addStudioSubscriber(ws) {
    this.studioSubscribers.add(ws);
    this.sendJson(ws, { type: "studio_sync", sites: this.store.listSites() });
  }

  removeStudioSubscriber(ws) {
    this.studioSubscribers.delete(ws);
  }

  sendJson(ws, payload) {
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify(payload));
    }
  }

  broadcastSite(slug, payload) {
    const subs = this.siteSubscribers.get(slug);
    if (subs) {
      for (const client of subs) {
        this.sendJson(client, payload);
      }
    }
  }

  broadcastStudio(payload) {
    for (const client of this.studioSubscribers) {
      this.sendJson(client, payload);
    }
  }

  async sendSms({ to, site, baseUrl }) {
    const liveUrl = `${baseUrl}/s/${site.slug}`;
    const body = `DialDeploy: ${site.brandName} is live right now at ${liveUrl} — stay on the call and tell me what to tweak.`;

    const { accountSid, authToken, phoneNumber } = this.twilioConfig || {};
    if (accountSid && authToken && phoneNumber && to && !String(to).includes("simulator")) {
      const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`;
      const form = new URLSearchParams({
        To: to,
        From: phoneNumber,
        Body: body,
      });
      const basicAuth = Buffer.from(`${accountSid}:${authToken}`).toString("base64");
      try {
        const res = await this.fetchFn(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Basic ${basicAuth}`,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: form.toString(),
        });
        const event = {
          type: "sms_sent",
          mode: res.ok ? "twilio" : "twilio_error",
          status: res.status,
          to,
          body,
          liveUrl,
          slug: site.slug,
          ts: new Date().toISOString(),
        };
        this.broadcastStudio(event);
        return event;
      } catch (err) {
        const event = {
          type: "sms_sent",
          mode: "twilio_error",
          error: err instanceof Error ? err.message : String(err),
          to,
          body,
          liveUrl,
          slug: site.slug,
          ts: new Date().toISOString(),
        };
        this.broadcastStudio(event);
        return event;
      }
    }

    const simEvent = {
      type: "sms_sent",
      mode: "simulated",
      to: to || "+15550199",
      body,
      liveUrl,
      slug: site.slug,
      ts: new Date().toISOString(),
    };
    this.broadcastStudio(simEvent);
    return simEvent;
  }

  async streamReplyTokens(ws, text, signal) {
    const chunks = splitIntoSpeechChunks(text);
    for (let i = 0; i < chunks.length; i += 1) {
      if (signal?.aborted || ws.readyState !== 1) {
        return false;
      }
      const isLast = i === chunks.length - 1;
      this.sendJson(ws, {
        type: "text",
        token: chunks[i],
        last: isLast,
      });
      if (!isLast) {
        await new Promise((r) => setTimeout(r, 12));
      }
    }
    return true;
  }

  handleTwilioConnection(ws, reqHost = null) {
    const session = {
      callSid: `sim_${Date.now().toString(36)}`,
      from: "+15550199-simulator",
      to: this.twilioConfig?.phoneNumber || "+15550100",
      baseUrl: this.resolvePublicBase(reqHost),
      activeSlug: null,
      smsDispatched: false,
      silentMode: false,
      activeAbort: null,
    };
    this.sessions.set(ws, session);

    ws.on("message", async (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }

      if (msg.type === "setup") {
        session.callSid = msg.callSid || session.callSid;
        session.from = msg.from || session.from;
        session.to = msg.to || session.to;
        if (msg.customParameters?.slug && this.store.getSite(msg.customParameters.slug)) {
          session.activeSlug = msg.customParameters.slug;
          session.smsDispatched = true;
        }
        this.broadcastStudio({
          type: "call_status",
          status: "connected",
          callSid: session.callSid,
          from: session.from,
          activeSlug: session.activeSlug,
        });
        return;
      }

      if (msg.type === "interrupt") {
        if (session.activeAbort) {
          session.activeAbort.abort();
          session.activeAbort = null;
        }
        this.broadcastStudio({
          type: "call_interrupted",
          callSid: session.callSid,
          utteranceUntilInterrupt: msg.utteranceUntilInterrupt || "",
        });
        return;
      }

      if (msg.type === "dtmf") {
        await this.handleDtmf(ws, session, String(msg.digit || ""));
        return;
      }

      if (msg.type === "prompt") {
        if (msg.last === false) return;
        const utterance = String(msg.voicePrompt || msg.text || "").trim();
        if (!utterance) return;
        await this.handlePrompt(ws, session, utterance);
      }
    });

    ws.on("close", () => {
      if (session.activeAbort) session.activeAbort.abort();
      if (session.activeSlug) {
        this.broadcastSite(session.activeSlug, {
          type: "call_status",
          status: "ended",
          activeCall: false,
          slug: session.activeSlug,
        });
      }
      this.broadcastStudio({
        type: "call_status",
        status: "ended",
        callSid: session.callSid,
      });
      this.sessions.delete(ws);
    });
  }

  async handlePrompt(ws, session, utterance) {
    if (session.activeAbort) {
      session.activeAbort.abort();
    }
    const controller = new AbortController();
    session.activeAbort = controller;

    this.broadcastStudio({
      type: "voice_turn",
      speaker: "caller",
      text: utterance,
      callSid: session.callSid,
    });

    try {
      const currentSite = session.activeSlug ? this.store.getSite(session.activeSlug) : null;
      const compiled = await compileVoiceUtterance({
        utterance,
        currentSite,
        llmConfig: this.llmConfig,
        signal: controller.signal,
        silentMode: session.silentMode,
      });
      if (controller.signal.aborted) return;

      if (compiled.action === "noop") {
        this.broadcastStudio({
          type: "voice_ignored",
          text: utterance,
          reason: compiled.summary,
          callSid: session.callSid,
        });
        return;
      }

      let site;
      if (compiled.action === "undo" && session.activeSlug) {
        const undoRes = await this.store.undoSite(session.activeSlug);
        site = undoRes.site;
      } else if (!currentSite || compiled.action === "create") {
        site = await this.store.createSite(compiled.spec);
        session.activeSlug = site.slug;
      } else {
        site = await this.store.updateSite(session.activeSlug, compiled.spec);
      }

      const updatePayload = {
        type: "site_update",
        site,
        changeSummary: compiled.summary,
        activeCall: true,
      };
      this.broadcastSite(site.slug, updatePayload);
      this.broadcastStudio(updatePayload);

      if (!session.smsDispatched) {
        session.smsDispatched = true;
        await this.sendSms({ to: session.from, site, baseUrl: session.baseUrl });
      }

      if (!session.silentMode) {
        this.broadcastStudio({
          type: "voice_turn",
          speaker: "agent",
          text: compiled.spokenReply,
          slug: site.slug,
        });
        await this.streamReplyTokens(ws, compiled.spokenReply, controller.signal);
      }
    } catch (err) {
      if (err?.name === "AbortError") return;
      if (!session.silentMode) {
        await this.streamReplyTokens(
          ws,
          "Sorry, I hit a quick snag updating that section. Could you repeat what you'd like changed?",
          controller.signal,
        );
      }
    } finally {
      if (session.activeAbort === controller) {
        session.activeAbort = null;
      }
    }
  }

  async handleDtmf(ws, session, digit) {
    if (digit === "0") {
      session.silentMode = !session.silentMode;
      const modeMsg = {
        type: "copilot_mode",
        silentMode: session.silentMode,
        callSid: session.callSid,
      };
      this.broadcastStudio(modeMsg);
      if (session.activeSlug) {
        this.broadcastSite(session.activeSlug, modeMsg);
      }
      await this.streamReplyTokens(
        ws,
        session.silentMode
          ? "Silent co-pilot mode on. I'll listen quietly and update your site live."
          : "Voice replies back on.",
        null,
      );
      return;
    }

    if (!session.activeSlug) {
      if (!session.silentMode) {
        await this.streamReplyTokens(ws, "Describe your website first, then you can use keypad shortcuts.", null);
      }
      return;
    }

    const current = this.store.getSite(session.activeSlug);
    if (!current) return;

    if (digit === "1") {
      await this.sendSms({ to: session.from, site: current, baseUrl: session.baseUrl });
      if (!session.silentMode) {
        await this.streamReplyTokens(ws, `Just re-texted the link for ${current.brandName}.`, null);
      }
      return;
    }

    if (digit === "2") {
      const idx = THEMES.indexOf(current.theme);
      const nextTheme = THEMES[(idx + 1) % THEMES.length];
      const updated = await this.store.updateSite(current.slug, { ...current, theme: nextTheme });
      const payload = {
        type: "site_update",
        site: updated,
        changeSummary: `DTMF 2: theme -> ${nextTheme}`,
        activeCall: true,
      };
      this.broadcastSite(updated.slug, payload);
      this.broadcastStudio(payload);
      if (!session.silentMode) {
        await this.streamReplyTokens(ws, `Switched theme to ${nextTheme.replace("-", " ")}.`, null);
      }
      return;
    }

    if (digit === "9") {
      const undoRes = await this.store.undoSite(current.slug);
      const payload = {
        type: "site_update",
        site: undoRes.site,
        changeSummary: undoRes.undone ? "DTMF 9: reverted to previous version" : "Already at initial version",
        activeCall: true,
      };
      this.broadcastSite(undoRes.site.slug, payload);
      this.broadcastStudio(payload);
      if (!session.silentMode) {
        await this.streamReplyTokens(
          ws,
          undoRes.undone ? `Rolled back to version ${undoRes.site.version}.` : "Already at version 1.",
          null,
        );
      }
    }
  }
}

