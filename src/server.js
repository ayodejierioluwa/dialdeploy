/**
 * DialDeploy HTTP + WebSocket Server.
 * Serves the minimalist Call Studio (/), live morphing deployed sites (/s/:slug),
 * Twilio ConversationRelay webhook (POST /twilio/voice), and dual WebSocket endpoints
 * (/ws/twilio, /ws/site/:slug, /ws/studio).
 */

import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

import { isValidSlug, SiteStore } from "./site-store.js";
import { buildConversationRelayTwiml, verifyTwilioRequest } from "./twilio-security.js";
import { ConversationRelayManager } from "./twilio-relay.js";

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "public");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
};

const CSP_HEADER =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' ws: wss:; frame-src 'self'; object-src 'none'; base-uri 'self';";

function readRequestBody(req, limitBytes = 65536) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error("Request body too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(data));
}

async function servePublicFile(res, relPath) {
  const safePath = path.resolve(PUBLIC_DIR, relPath);
  if (!safePath.startsWith(PUBLIC_DIR + path.sep) && safePath !== PUBLIC_DIR) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }
  try {
    const data = await fs.readFile(safePath);
    const ext = path.extname(safePath);
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Content-Security-Policy": CSP_HEADER,
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "SAMEORIGIN",
    });
    res.end(data);
  } catch {
    sendJson(res, 404, { error: "Not found" });
  }
}

export async function createDialDeployServer({
  host = process.env.HOST || "127.0.0.1",
  port = Number(process.env.PORT ?? 8787),
  dataFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "sites.json"),
  publicBaseUrl = process.env.PUBLIC_BASE_URL || "",
  twilioConfig = {
    accountSid: process.env.TWILIO_ACCOUNT_SID || "",
    authToken: process.env.TWILIO_AUTH_TOKEN || "",
    phoneNumber: process.env.TWILIO_PHONE_NUMBER || "",
  },
  llmConfig = {
    apiKey: process.env.LLM_API_KEY || "",
    baseUrl: process.env.LLM_BASE_URL || "https://api.openai.com/v1",
    model: process.env.LLM_MODEL || "gpt-4o-mini",
  },
  fetchFn = globalThis.fetch,
} = {}) {
  const store = new SiteStore({ dataFile });
  await store.init();

  const relay = new ConversationRelayManager({
    store,
    publicBaseUrl,
    twilioConfig,
    llmConfig,
    fetchFn,
  });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || `${host}:${port}`}`);
    const pathname = url.pathname;

    if (req.method === "GET" && pathname === "/api/health") {
      sendJson(res, 200, {
        ok: true,
        twilioConfigured: Boolean(twilioConfig.accountSid && twilioConfig.authToken && twilioConfig.phoneNumber),
        twilioPhoneNumber: twilioConfig.phoneNumber || null,
        llmConfigured: Boolean(llmConfig.apiKey),
        siteCount: store.listSites().length,
      });
      return;
    }

    if (req.method === "GET" && pathname === "/api/sites") {
      sendJson(res, 200, { sites: store.listSites() });
      return;
    }

    if (req.method === "GET" && pathname.startsWith("/api/sites/")) {
      const slug = pathname.slice("/api/sites/".length);
      if (!isValidSlug(slug)) {
        sendJson(res, 400, { error: "Invalid site slug" });
        return;
      }
      const site = store.getSite(slug);
      if (!site) {
        sendJson(res, 404, { error: "Site not found" });
        return;
      }
      sendJson(res, 200, { site });
      return;
    }

    if (req.method === "POST" && pathname === "/twilio/voice") {
      try {
        const rawBody = await readRequestBody(req);
        const params = Object.fromEntries(new URLSearchParams(rawBody).entries());
        const proto = req.headers["x-forwarded-proto"] || "http";
        const hostHdr = req.headers.host || `${host}:${port}`;
        const fullWebhookUrl = publicBaseUrl
          ? `${publicBaseUrl.replace(/\/+$/, "")}/twilio/voice`
          : `${proto}://${hostHdr}/twilio/voice`;

        const sigCheck = verifyTwilioRequest({
          authToken: twilioConfig.authToken,
          url: fullWebhookUrl,
          params,
          signatureHeader: req.headers["x-twilio-signature"],
        });

        if (!sigCheck.verified) {
          sendJson(res, 403, { error: sigCheck.reason });
          return;
        }

        const wsProto = proto === "https" || publicBaseUrl.startsWith("https://") ? "wss" : "ws";
        const wsHost = publicBaseUrl ? new URL(publicBaseUrl).host : hostHdr;
        const twiml = buildConversationRelayTwiml({
          wsUrl: `${wsProto}://${wsHost}/ws/twilio`,
        });
        res.writeHead(200, { "Content-Type": "text/xml; charset=utf-8" });
        res.end(twiml);
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "Bad request" });
      }
      return;
    }

    if (req.method === "GET" && pathname.startsWith("/s/")) {
      const slug = pathname.slice("/s/".length).replace(/\/+$/, "");
      if (!isValidSlug(slug)) {
        sendJson(res, 400, { error: "Invalid site slug" });
        return;
      }
      await servePublicFile(res, "site.html");
      return;
    }

    if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
      await servePublicFile(res, "index.html");
      return;
    }

    if (req.method === "GET") {
      const trimmed = pathname.replace(/^\/+/, "");
      await servePublicFile(res, trimmed);
      return;
    }

    sendJson(res, 405, { error: "Method not allowed" });
  });

  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || `${host}:${port}`}`);
    const p = url.pathname;

    if (p === "/ws/twilio" || p === "/ws/studio" || p.startsWith("/ws/site/")) {
      wss.handleUpgrade(req, socket, head, (ws) => {
        if (p === "/ws/twilio") {
          relay.handleTwilioConnection(ws, req.headers.host);
        } else if (p === "/ws/studio") {
          relay.addStudioSubscriber(ws);
          ws.on("close", () => relay.removeStudioSubscriber(ws));
        } else {
          const slug = p.slice("/ws/site/".length);
          if (!isValidSlug(slug)) {
            ws.close(1008, "Invalid slug");
            return;
          }
          relay.addSiteSubscriber(slug, ws);
          ws.on("close", () => relay.removeSiteSubscriber(slug, ws));
        }
      });
    } else {
      socket.destroy();
    }
  });

  await new Promise((resolve) => server.listen(port, host, resolve));
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const resolvedBaseUrl = publicBaseUrl || `http://${host}:${actualPort}`;
  relay.publicBaseUrl = resolvedBaseUrl.replace(/\/+$/, "");

  return {
    server,
    wss,
    store,
    relay,
    port: actualPort,
    baseUrl: resolvedBaseUrl,
    close: () =>
      new Promise((resolve) => {
        wss.clients.forEach((client) => client.terminate());
        wss.close(() => server.close(resolve));
      }),
  };
}

// Run directly when invoked via `node src/server.js`
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const instance = await createDialDeployServer();
  console.log(`DialDeploy listening at ${instance.baseUrl}`);
}

