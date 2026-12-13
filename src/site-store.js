/**
 * Atomic, slug-validated in-memory + JSON file store with version undo history.
 */

import fs from "node:fs/promises";
import path from "node:path";

const SLUG_RE = /^[a-z0-9-]{3,48}$/;
const MAX_HISTORY = 20;

export function sanitizeSlug(input, fallback = "voice-site") {
  const cleaned = String(input || "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  if (SLUG_RE.test(cleaned)) return cleaned;
  return fallback;
}

export function isValidSlug(slug) {
  return typeof slug === "string" && SLUG_RE.test(slug);
}

function clone(val) {
  return JSON.parse(JSON.stringify(val));
}

export class SiteStore {
  constructor({ dataFile = null } = {}) {
    this.dataFile = dataFile;
    this.records = new Map();
  }

  async init() {
    if (!this.dataFile) return;
    try {
      const raw = await fs.readFile(this.dataFile, "utf8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const rec of parsed) {
          if (rec?.current?.slug && isValidSlug(rec.current.slug)) {
            this.records.set(rec.current.slug, rec);
          }
        }
      }
    } catch {
      // Fresh store when file does not exist yet
    }
  }

  async persist() {
    if (!this.dataFile) return;
    const dir = path.dirname(this.dataFile);
    await fs.mkdir(dir, { recursive: true });
    const tmpPath = `${this.dataFile}.${process.pid}.${Date.now()}.tmp`;
    const serialized = JSON.stringify(Array.from(this.records.values()), null, 2);
    await fs.writeFile(tmpPath, serialized, "utf8");
    await fs.rename(tmpPath, this.dataFile);
  }

  uniqueSlug(baseSlug) {
    let candidate = sanitizeSlug(baseSlug);
    if (!this.records.has(candidate)) return candidate;
    for (let i = 2; i < 100; i += 1) {
      const next = sanitizeSlug(`${candidate.slice(0, 44)}-${i}`);
      if (!this.records.has(next)) return next;
    }
    return sanitizeSlug(`${candidate.slice(0, 40)}-${Date.now().toString(36)}`);
  }

  async createSite(spec) {
    const slug = this.uniqueSlug(spec.slug || spec.brandName);
    const now = new Date().toISOString();
    const initial = {
      ...clone(spec),
      slug,
      version: 1,
      updatedAt: now,
    };
    this.records.set(slug, { current: initial, history: [] });
    await this.persist();
    return clone(initial);
  }

  async updateSite(slug, nextSpec) {
    if (!isValidSlug(slug) || !this.records.has(slug)) {
      throw new Error(`Site "${slug}" not found.`);
    }
    const rec = this.records.get(slug);
    rec.history.push(clone(rec.current));
    if (rec.history.length > MAX_HISTORY) {
      rec.history.shift();
    }
    const updated = {
      ...clone(nextSpec),
      slug,
      version: rec.current.version + 1,
      updatedAt: new Date().toISOString(),
    };
    rec.current = updated;
    await this.persist();
    return clone(updated);
  }

  async undoSite(slug) {
    if (!isValidSlug(slug) || !this.records.has(slug)) {
      throw new Error(`Site "${slug}" not found.`);
    }
    const rec = this.records.get(slug);
    if (!rec.history.length) {
      return { undone: false, site: clone(rec.current) };
    }
    rec.current = rec.history.pop();
    rec.current.updatedAt = new Date().toISOString();
    await this.persist();
    return { undone: true, site: clone(rec.current) };
  }

  getSite(slug) {
    if (!isValidSlug(slug)) return null;
    const rec = this.records.get(slug);
    return rec ? clone(rec.current) : null;
  }

  listSites() {
    return Array.from(this.records.values())
      .map((r) => clone(r.current))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }
}

