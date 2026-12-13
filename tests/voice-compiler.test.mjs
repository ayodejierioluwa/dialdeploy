import test from "node:test";
import assert from "node:assert/strict";

import { compileVoiceUtterance, sanitizeSiteSpec } from "../src/voice-compiler.js";
import { SiteStore } from "../src/site-store.js";

test("compiles spoken business prompt into structured SiteSpec, morphs live, and undoes cleanly", async () => {
  const store = new SiteStore();
  const created = await compileVoiceUtterance({
    utterance:
      "Build a clean booking site for Kemi's Artisan Bakery in Lagos, warm cream theme, sourdough and croissants, WhatsApp order button",
  });
  assert.equal(created.action, "create");
  assert.equal(created.spec.brandName, "Kemi's Artisan Bakery");
  assert.equal(created.spec.theme, "warm-cream");
  assert.equal(created.spec.location, "Lagos");
  assert.equal(created.spec.ctaLabel, "Order on WhatsApp");
  assert.ok(created.spec.items.some((i) => /sourdough/i.test(i.name)));

  const savedV1 = await store.createSite(created.spec);
  assert.equal(savedV1.version, 1);

  const edited = await compileVoiceUtterance({
    utterance: "Switch to dark espresso and add a $12 cinnamon brioche",
    currentSite: savedV1,
  });
  assert.equal(edited.action, "update");
  assert.equal(edited.spec.theme, "dark-espresso");
  assert.equal(edited.spec.items[0].name, "Cinnamon Brioche");
  assert.equal(edited.spec.items[0].price, "$12");

  const savedV2 = await store.updateSite(savedV1.slug, edited.spec);
  assert.equal(savedV2.version, 2);

  const undoCmd = await compileVoiceUtterance({
    utterance: "Actually undo that change",
    currentSite: savedV2,
  });
  assert.equal(undoCmd.action, "undo");

  const reverted = await store.undoSite(savedV1.slug);
  assert.equal(reverted.undone, true);
  assert.equal(reverted.site.theme, "warm-cream");
  assert.equal(reverted.site.version, 1);
});

test("strips XSS angle brackets and rejects javascript: CTA URLs", () => {
  const sanitized = sanitizeSiteSpec({
    slug: "../../etc/passwd",
    brandName: `<script>alert(1)</script>Safe Cafe`,
    headline: `<b>Hello</b> World`,
    ctaHref: `javascript:alert(document.cookie)`,
    theme: "nonexistent-theme",
  });
  assert.equal(sanitized.slug, "etc-passwd");
  assert.equal(sanitized.brandName.includes("<"), false);
  assert.equal(sanitized.headline.includes("<"), false);
  assert.equal(sanitized.ctaHref, "#contact");
  assert.equal(sanitized.theme, "warm-cream");
});

test("ignores casual small talk in Silent Co-Pilot mode while still applying real site edits", async () => {
  const initial = await compileVoiceUtterance({
    utterance: "Build a site for Kemi's Bakery in Lagos",
  });

  const banter = await compileVoiceUtterance({
    utterance: "Hey good morning, how was your weekend?",
    currentSite: initial.spec,
    silentMode: true,
  });
  assert.equal(banter.action, "noop");

  const realEdit = await compileVoiceUtterance({
    utterance: "Switch to sage green and add matcha latte for $7",
    currentSite: initial.spec,
    silentMode: true,
  });
  assert.equal(realEdit.action, "update");
  assert.equal(realEdit.spec.theme, "sage-editorial");
  assert.equal(realEdit.spec.items[0].name, "Matcha Latte");
  assert.equal(realEdit.spec.items[0].price, "$7");
});

