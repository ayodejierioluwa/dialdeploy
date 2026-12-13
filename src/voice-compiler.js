/**
 * Structured Voice-to-Site Compiler.
 * Produces strictly validated SiteSpec JSON (never raw HTML/script) from natural speech,
 * using either an OpenAI-compatible LLM router or a fast zero-key deterministic compiler.
 */

import { sanitizeSlug } from "./site-store.js";

export const THEMES = ["warm-cream", "dark-espresso", "sage-editorial", "midnight-ink", "crisp-white"];

const CATEGORY_DEFAULTS = {
  bakery: {
    tagline: "Baked Fresh Every Morning",
    subheadline: "Small-batch loaves, viennoiserie, and warm hospitality made daily.",
    ctaLabel: "Order Pickup",
    hours: "Tue–Sun · 7:00 AM – 4:00 PM",
    items: [
      { name: "Country Sourdough", price: "$8", desc: "36-hour naturally leavened crusty loaf." },
      { name: "Butter Croissant", price: "$5", desc: "Flaky laminated French-butter pastry." },
      { name: "Cardamom Morning Bun", price: "$6", desc: "Caramelized brown sugar swirl baked crisp." },
    ],
  },
  cafe: {
    tagline: "Single-Origin Coffee & Quiet Tables",
    subheadline: "Hand-poured espresso, ceremonial matcha, and all-day breakfast.",
    ctaLabel: "Reserve a Table",
    hours: "Daily · 7:30 AM – 6:00 PM",
    items: [
      { name: "Single-Origin Flat White", price: "$5", desc: "Double ristretto with velvety microfoam." },
      { name: "Honey Oat Matcha", price: "$6", desc: "Uji ceremonial matcha lightly sweetened." },
      { name: "Whipped Ricotta Toast", price: "$11", desc: "Sourdough topped with figs and thyme." },
    ],
  },
  barber: {
    tagline: "Precision Cuts & Classic Shaves",
    subheadline: "Tailored grooming, hot-towel straight-razor shaves, and relaxed pacing.",
    ctaLabel: "Book Appointment",
    hours: "Tue–Sat · 9:00 AM – 7:00 PM",
    items: [
      { name: "Signature Haircut", price: "$45", desc: "Consultation, precision cut, and warm rinse." },
      { name: "Cut & Beard Trim", price: "$65", desc: "Full scissor cut with hot-towel beard line-up." },
      { name: "Traditional Hot Shave", price: "$40", desc: "Steamed towels, lather, and soothing balm." },
    ],
  },
  studio: {
    tagline: "Movement, Breath & Craft",
    subheadline: "Small-group sessions designed to restore focus and physical rhythm.",
    ctaLabel: "Book a Session",
    hours: "Mon–Sat · 6:30 AM – 8:00 PM",
    items: [
      { name: "Drop-In Studio Class", price: "$28", desc: "Single 60-minute guided mat or reformer class." },
      { name: "Five-Session Pack", price: "$125", desc: "Flexible pass valid for 60 days." },
      { name: "Private 1-on-1 Coaching", price: "$95", desc: "Tailored form assessment and program." },
    ],
  },
  general: {
    tagline: "Crafted Live by Voice",
    subheadline: "Clear service, honest pricing, and instant booking.",
    ctaLabel: "Book Now",
    hours: "Mon–Fri · 9:00 AM – 6:00 PM",
    items: [
      { name: "Intro Consultation", price: "$50", desc: "30-minute discovery and project scoping." },
      { name: "Standard Package", price: "$150", desc: "Complete core service with same-week turnaround." },
    ],
  },
};

export function cleanText(input, maxLen = 160) {
  return String(input ?? "")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function sanitizeHref(input) {
  const raw = String(input ?? "").trim();
  if (!raw || raw === "#contact") return "#contact";
  if (raw.startsWith("mailto:") || raw.startsWith("tel:")) return raw;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.href;
    }
  } catch {
    // Reject unsafe schemes such as javascript:, data:, vbscript:
  }
  return "#contact";
}

function detectTheme(text) {
  const t = text.toLowerCase();
  if (/\bdark\s+espresso\b|\bespresso\s+theme\b|\bdark\s+theme\b|\bdark\s+mode\b|\bmoody\b/.test(t)) return "dark-espresso";
  if (/\bmidnight\b|\bnavy\b|\bindigo\b|\bnight\b|\bobsidian\b/.test(t)) return "midnight-ink";
  if (/\bsage\b|\bgreen\b|\bearthy\b|\bbotanical\b/.test(t)) return "sage-editorial";
  if (/\bcrisp\b|\bminimal\s+white\b|\bpure\s+white\b|\bclean\s+white\b/.test(t)) return "crisp-white";
  if (/\bwarm\b|\bcream\b|\bpaper\b|\bsand\b/.test(t)) return "warm-cream";
  return null;
}

function detectCategory(text) {
  const t = text.toLowerCase();
  if (/bak|bread|pastry|croissant|sourdough|patisserie|cake/.test(t)) return "bakery";
  if (/cafe|coffee|espresso|roast|tea|bistro/.test(t)) return "cafe";
  if (/barber|salon|hair|groom|cut|shave/.test(t)) return "barber";
  if (/yoga|pilates|fitness|gym|studio|wellness|massage/.test(t)) return "studio";
  return "general";
}

function extractBrandName(text) {
  const m = text.match(
    /(?:for|called|named)\s+([A-Z0-9][A-Za-z0-9'’&\-\s]{2,44}?)(?=\s+(?:in|with|on|theme|style)\b|\s*[,.\n]|$)/i,
  );
  if (m && m[1]) {
    return cleanText(
      m[1].replace(/\b(a|an|the)\s+/i, "").trim(),
      56,
    );
  }
  return "Atelier Studio";
}

function extractLocation(text) {
  const m = text.match(/\bin\s+([A-Z][A-Za-z\s'-]{2,34}?)(?=\s+(?:with|on|theme|style)\b|\s*[,.\n]|$)/i);
  return m && m[1] ? cleanText(m[1], 48) : "Downtown · Open Locally";
}

function extractCta(text, fallbackLabel) {
  const lower = text.toLowerCase();
  if (/whatsapp/.test(lower)) {
    return {
      ctaLabel: "Order on WhatsApp",
      ctaHref: "https://wa.me/15550199",
    };
  }
  if (/book|appoint|reserv/.test(lower)) {
    return { ctaLabel: fallbackLabel || "Book Now", ctaHref: "#contact" };
  }
  if (/order|buy|shop|menu/.test(lower)) {
    return { ctaLabel: "Place Order", ctaHref: "#contact" };
  }
  return { ctaLabel: fallbackLabel || "Get in Touch", ctaHref: "#contact" };
}

function titleCase(str) {
  return str
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function extractAddedItems(text) {
  const results = [];
  // Pattern 1: "add a $12 cinnamon brioche" or "add $8 sourdough"
  const p1 = /\badd\s+(?:an?\s+)?(\$?\d+(?:\.\d{1,2})?)\s+([a-z0-9'’\-\s]{2,36}?)(?=\s+(?:for|at|with|,|\.|\band\b|$)|$)/gi;
  let match;
  while ((match = p1.exec(text)) !== null) {
    const rawPrice = match[1].startsWith("$") ? match[1] : `$${match[1]}`;
    const name = titleCase(cleanText(match[2], 48));
    if (name) {
      results.push({ name, price: rawPrice, desc: "Added live during voice session." });
    }
  }
  // Pattern 2: "add espresso for $5"
  const p2 = /\badd\s+(?:an?\s+)?([a-z0-9'’\-\s]{2,36}?)\s+(?:for|at)\s+(\$?\d+(?:\.\d{1,2})?)/gi;
  while ((match = p2.exec(text)) !== null) {
    const rawPrice = match[2].startsWith("$") ? match[2] : `$${match[2]}`;
    const name = titleCase(cleanText(match[1], 48));
    if (name && !results.some((r) => r.name.toLowerCase() === name.toLowerCase())) {
      results.push({ name, price: rawPrice, desc: "Added live during voice session." });
    }
  }
  // Pattern 3: plain "add cinnamon brioche" without price
  if (results.length === 0) {
    const p3 = /\badd\s+(?:an?\s+)?([a-z][a-z0-9'’\-\s]{2,34}?)(?=\s*(?:,|to menu|\.|$))/i;
    const m3 = text.match(p3);
    if (m3 && m3[1] && !/headline|theme|section|button|hours/.test(m3[1].toLowerCase())) {
      results.push({ name: titleCase(cleanText(m3[1], 48)), price: "$9", desc: "Added live during voice session." });
    }
  }
  return results;
}

export function sanitizeSiteSpec(spec) {
  const theme = THEMES.includes(spec.theme) ? spec.theme : "warm-cream";
  const items = Array.isArray(spec.items)
    ? spec.items.slice(0, 12).map((it) => ({
        name: cleanText(it?.name || "Featured Item", 60),
        price: cleanText(it?.price || "", 16),
        desc: cleanText(it?.desc || "", 140),
      }))
    : [];

  return {
    slug: sanitizeSlug(spec.slug || spec.brandName || "voice-site"),
    brandName: cleanText(spec.brandName || "Atelier Studio", 60),
    category: cleanText(spec.category || "general", 32),
    tagline: cleanText(spec.tagline || "Crafted Live by Voice", 90),
    headline: cleanText(spec.headline || spec.brandName || "Welcome", 110),
    subheadline: cleanText(spec.subheadline || "", 180),
    theme,
    location: cleanText(spec.location || "", 60),
    hours: cleanText(spec.hours || "", 60),
    ctaLabel: cleanText(spec.ctaLabel || "Book Now", 36),
    ctaHref: sanitizeHref(spec.ctaHref),
    items,
  };
}

async function callLlmCompiler({ utterance, currentSite, llmConfig, signal, silentMode = false }) {
  const endpoint = `${String(llmConfig.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "")}/chat/completions`;
  const sys = [
    "You compile spoken phone instructions into a clean structured JSON website update.",
    `Allowed themes: ${THEMES.join(", ")}.`,
    silentMode
      ? 'SILENT CO-PILOT MODE: You are listening quietly on a client call. If the speaker is just making small talk, greetings, or off-topic remarks with no concrete website info/changes, return {"action":"noop","spokenReply":"","summary":"Ignored small talk","spec":null}.'
      : "",
    "Never output HTML or scripts. Preserve fields the user didn't change.",
    'Return ONLY JSON: {"action":"create"|"update"|"undo"|"noop","spokenReply":"1-2 short natural sentences to say over the phone","summary":"short change tag","spec":{slug,brandName,category,tagline,headline,subheadline,theme,location,hours,ctaLabel,ctaHref,items:[{name,price,desc}]}}',
  ]
    .filter(Boolean)
    .join("\n");

  const res = await fetch(endpoint, {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${llmConfig.apiKey}`,
    },
    body: JSON.stringify({
      model: llmConfig.model || "gpt-4o-mini",
      temperature: 0.2,
      messages: [
        { role: "system", content: sys },
        {
          role: "user",
          content: JSON.stringify({ currentSite, spokenUtterance: utterance, silentMode }),
        },
      ],
    }),
  });
  if (!res.ok) {
    throw new Error(`LLM HTTP ${res.status}`);
  }
  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content || "";
  const cleaned = content.replace(/^```json\s*/i, "").replace(/```$/, "").trim();
  const parsed = JSON.parse(cleaned);
  if (parsed.action === "noop") {
    return {
      action: "noop",
      spokenReply: "",
      summary: cleanText(parsed.summary || "Ignored small talk", 80),
      spec: currentSite,
    };
  }
  return {
    action: parsed.action || (currentSite ? "update" : "create"),
    spokenReply: cleanText(parsed.spokenReply || "Done, I've updated your site.", 220),
    summary: cleanText(parsed.summary || "Voice update applied", 80),
    spec: sanitizeSiteSpec(parsed.spec || currentSite || {}),
  };
}

export async function compileVoiceUtterance({
  utterance,
  currentSite = null,
  llmConfig = null,
  signal = null,
  silentMode = false,
}) {
  const text = String(utterance || "").trim();
  if (!text) {
    throw new Error("Empty voice utterance.");
  }

  if (currentSite && /\bundo\b|\brevert\b|\bgo back\b/i.test(text)) {
    return {
      action: "undo",
      spokenReply: "Done — I rolled the site back to your previous version.",
      summary: "Reverted to previous version",
      spec: currentSite,
    };
  }

  if (llmConfig?.apiKey) {
    try {
      return await callLlmCompiler({ utterance: text, currentSite, llmConfig, signal, silentMode });
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      // Graceful fallback to deterministic compiler if external LLM fails or rate-limits
    }
  }

  // Creating a brand-new site from voice description
  if (!currentSite) {
    const hasSiteIntent = /(build|create|site|page|website|bakery|cafe|coffee|barber|salon|studio|clinic|restaurant|shop|store|for\s+[A-Z]|named|called|whatsapp|booking|menu)/i.test(
      text,
    );
    if (silentMode && !hasSiteIntent) {
      return {
        action: "noop",
        spec: null,
        summary: "Listening silently for site details",
        spokenReply: "",
      };
    }

    const category = detectCategory(text);
    const defaults = CATEGORY_DEFAULTS[category];
    const brandName = extractBrandName(text);
    const location = extractLocation(text);
    const theme = detectTheme(text) || "warm-cream";
    const { ctaLabel, ctaHref } = extractCta(text, defaults.ctaLabel);

    const items = [...defaults.items];
    // Highlight mentioned specialties at top of menu if user named them (e.g. "sourdough and croissants")
    if (/sourdough/i.test(text) && !items.some((i) => /sourdough/i.test(i.name))) {
      items.unshift({ name: "House Sourdough", price: "$8", desc: "Naturally leavened crisp crust loaf." });
    }
    if (/croissant/i.test(text) && !items.some((i) => /croissant/i.test(i.name))) {
      items.push({ name: "Butter Croissant", price: "$5", desc: "Hand-laminated golden pastry." });
    }

    const spec = sanitizeSiteSpec({
      slug: sanitizeSlug(brandName),
      brandName,
      category,
      tagline: defaults.tagline,
      headline: brandName,
      subheadline: defaults.subheadline,
      theme,
      location,
      hours: defaults.hours,
      ctaLabel,
      ctaHref,
      items,
    });

    return {
      action: "create",
      spec,
      summary: `Created ${spec.brandName} (${spec.theme})`,
      spokenReply: `Got it. ${spec.brandName} is live right now with the ${spec.theme.replace("-", " ")} look. I just texted you the link so you can watch updates happen live.`,
    };
  }

  // Conversational live update on an active site
  const next = JSON.parse(JSON.stringify(currentSite));
  const changes = [];

  const nextTheme = detectTheme(text);
  if (nextTheme && nextTheme !== next.theme) {
    next.theme = nextTheme;
    changes.push(`theme -> ${nextTheme}`);
  }

  const headlineMatch = text.match(/(?:headline|title)\s+(?:to|say|read)\s+["'“]?([^"'”\n.]{3,90})["'”]?/i);
  if (headlineMatch?.[1]) {
    next.headline = cleanText(headlineMatch[1], 110);
    changes.push(`headline updated`);
  }

  const subMatch = text.match(/(?:subheadline|subtitle|description)\s+(?:to|say|read)\s+["'“]?([^"'”\n]{4,160})["'”]?/i);
  if (subMatch?.[1]) {
    next.subheadline = cleanText(subMatch[1], 180);
    changes.push("subheadline updated");
  }

  const hoursMatch = text.match(/(?:hours|open)\s+(?:to|are)\s+([^.,\n]{4,50})/i);
  if (hoursMatch?.[1]) {
    next.hours = cleanText(hoursMatch[1], 60);
    changes.push("hours updated");
  }

  const locMatch = text.match(/(?:location|located)\s+(?:in|at|to)\s+([^.,\n]{2,48})/i);
  if (locMatch?.[1]) {
    next.location = cleanText(locMatch[1], 60);
    changes.push("location updated");
  }

  const removeMatch = text.match(/\b(?:remove|delete)\s+(?:the\s+)?([a-z0-9'’\-\s]{2,40})/i);
  if (removeMatch?.[1]) {
    const needle = removeMatch[1].trim().toLowerCase();
    const beforeLen = next.items.length;
    next.items = next.items.filter((it) => !it.name.toLowerCase().includes(needle));
    if (next.items.length < beforeLen) {
      changes.push(`removed ${removeMatch[1].trim()}`);
    }
  }

  const added = extractAddedItems(text);
  for (const item of added) {
    next.items = [item, ...next.items.filter((it) => it.name.toLowerCase() !== item.name.toLowerCase())];
    changes.push(`added ${item.name} (${item.price})`);
  }

  if (/whatsapp/i.test(text) && next.ctaLabel !== "Order on WhatsApp") {
    next.ctaLabel = "Order on WhatsApp";
    next.ctaHref = "https://wa.me/15550199";
    changes.push("CTA -> Order on WhatsApp");
  } else {
    const ctaMatch = text.match(/(?:button|cta)\s+(?:to|say)\s+["'“]?([^"'”\n]{2,32})["'”]?/i);
    if (ctaMatch?.[1]) {
      next.ctaLabel = cleanText(ctaMatch[1], 36);
      changes.push(`button -> ${next.ctaLabel}`);
    }
  }

  if (changes.length === 0) {
    if (silentMode) {
      return {
        action: "noop",
        spec: currentSite,
        summary: "Ignored small talk",
        spokenReply: "",
      };
    }
    next.subheadline = cleanText(text, 180);
    changes.push("updated subheadline");
  }

  const sanitized = sanitizeSiteSpec(next);
  const summary = changes.join(", ");
  return {
    action: "update",
    spec: sanitized,
    summary,
    spokenReply: `Updated ${sanitized.brandName}: ${summary}. Look at your screen now — anything else you want to adjust?`,
  };
}
