/**
 * DialDeploy Standalone Live Site Renderer (/s/:slug).
 * Zero innerHTML: constructs all DOM safely and morphs live over WebSockets.
 */

const THEME_CLASSES = [
  "theme-warm-cream",
  "theme-dark-espresso",
  "theme-sage-editorial",
  "theme-midnight-ink",
  "theme-crisp-white",
];

const el = (id) => document.getElementById(id);

function clearNode(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function safeHref(raw) {
  const s = String(raw || "").trim();
  if (!s || s === "#contact") return "#contact";
  if (s.startsWith("mailto:") || s.startsWith("tel:")) return s;
  try {
    const parsed = new URL(s);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.href;
  } catch {
    // Reject unsafe schemes
  }
  return "#contact";
}

function applySite(site, activeCall = null) {
  if (!site) return;

  document.title = `${site.brandName} — Built via DialDeploy`;
  for (const cls of THEME_CLASSES) {
    document.body.classList.remove(cls);
  }
  const themeClass = `theme-${site.theme}`;
  document.body.classList.add(THEME_CLASSES.includes(themeClass) ? themeClass : "theme-warm-cream");

  el("siteBrand").textContent = site.brandName;
  el("siteTagline").textContent = site.tagline;
  el("siteHeadline").textContent = site.headline;
  el("siteSubheadline").textContent = site.subheadline;

  const cta = el("siteCta");
  cta.textContent = site.ctaLabel || "Book Now";
  const href = safeHref(site.ctaHref);
  cta.href = href;
  if (href.startsWith("http")) {
    cta.target = "_blank";
    cta.rel = "noopener noreferrer";
  } else {
    cta.removeAttribute("target");
    cta.removeAttribute("rel");
  }

  el("siteLocation").textContent = site.location || "";
  el("siteHours").textContent = site.hours ? `Hours: ${site.hours}  ·  v${site.version}` : `v${site.version}`;

  const list = el("siteItems");
  clearNode(list);
  for (const item of site.items || []) {
    const row = document.createElement("div");
    row.className = "site-item-row";

    const left = document.createElement("div");
    const name = document.createElement("div");
    name.className = "site-item-name";
    name.textContent = item.name;
    const desc = document.createElement("p");
    desc.className = "site-item-desc";
    desc.textContent = item.desc || "";
    left.append(name, desc);

    const price = document.createElement("div");
    price.className = "site-item-price";
    price.textContent = item.price || "";

    row.append(left, price);
    list.appendChild(row);
  }

  const badge = el("siteLiveBadge");
  if (activeCall === true) {
    badge.classList.add("active");
    badge.textContent = `● Live on call · v${site.version}`;
  } else {
    badge.classList.remove("active");
    badge.textContent = `Live · v${site.version}`;
  }
}

async function init() {
  const parts = window.location.pathname.split("/").filter(Boolean);
  const slug = parts[parts.length - 1];
  if (!slug) return;

  try {
    const res = await fetch(`/api/sites/${encodeURIComponent(slug)}`);
    if (!res.ok) {
      el("siteBrand").textContent = "Site not found";
      el("siteHeadline").textContent = "This DialDeploy site hasn't been created yet.";
      return;
    }
    const data = await res.json();
    applySite(data.site, false);
  } catch {
    el("siteBrand").textContent = "Connection error";
    return;
  }

  const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${wsProto}//${window.location.host}/ws/site/${encodeURIComponent(slug)}`);

  ws.addEventListener("message", (evt) => {
    let msg;
    try {
      msg = JSON.parse(evt.data);
    } catch {
      return;
    }
    if (msg.type === "site_snapshot") {
      applySite(msg.site, false);
    } else if (msg.type === "site_update") {
      applySite(msg.site, Boolean(msg.activeCall));
    } else if (msg.type === "call_status") {
      const badge = el("siteLiveBadge");
      if (!msg.activeCall) {
        badge.classList.remove("active");
        badge.textContent = badge.textContent.replace("● Live on call", "Live");
      }
    }
  });
}

init();

