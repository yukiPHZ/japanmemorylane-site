import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");
const baseURL = process.env.TEST_URL || "http://127.0.0.1:8789";
const root = fileURLToPath(new URL("../", import.meta.url));
const output = `${root}.wrangler/reliability`;
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
const failures = [];
const fixtures = ["quiet-window-rain.jpg", "distant-train.jpg", "small-shrine.jpg", "night-alley.jpg", "vending-machine-light.jpg", "quiet-window-rain.jpg", "small-shrine.jpg"].map((name) => `${root}public/assets/${name}`);
const context = await browser.newContext({ viewport: { width: 390, height: 700 }, acceptDownloads: true });
const escapedPoemRequests = [];
await context.route("**/api/poem", (route) => {
  escapedPoemRequests.push(route.request().url());
  return route.abort();
});
const page = await context.newPage();
page.on("pageerror", (e) => failures.push(e.message));
await page.addInitScript(() => {
  window.__mode = "success";
  window.__calls = [];
  window.__urls = new Set();
  const create = URL.createObjectURL.bind(URL);
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (blob) => { const url = create(blob); window.__urls.add(url); return url; };
  URL.revokeObjectURL = (url) => { window.__urls.delete(url); revoke(url); };
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (url, options) => {
    if (url !== "/api/poem") return nativeFetch(url, options);
    const call = { time: Date.now(), file: options.body.get("image"), aborted: false };
    window.__calls.push(call);
    options.signal.addEventListener("abort", () => { call.aborted = true; });
    // Deliberately ignore abort: the application must still settle the Promise.
    if (window.__mode === "timeout" || (window.__mode === "partial-timeout" && window.__calls.length !== 1)) return new Promise(() => {});
    if (window.__mode === "body-timeout") return Promise.resolve({ ok: true, json: () => new Promise(() => {}) });
    if (window.__mode === "schema") return Promise.resolve(new Response(JSON.stringify({ stage: "schema_validation", status: 500 }), { status: 500 }));
    if (window.__mode === "offline") return Promise.reject(new TypeError("network"));
    if (window.__mode === "partial" && window.__calls.length === 2) return Promise.resolve(new Response(JSON.stringify({ stage: "invalid_image", status: 400 }), { status: 400 }));
    if (window.__mode === "retry" && window.__calls.length === 1) return Promise.resolve(new Response(JSON.stringify({ stage: "openai_request", status: 429 }), { status: 500 }));
    return Promise.resolve(new Response(JSON.stringify({
      japanese_poem: "窓の端に\n昨日の雨が\n残っていた",
      english_poem: "Rain remains,\\nat the window.",
      mood_tags: [window.__calls.length % 2 ? "quiet" : "bright"],
    }), { status: 200 }));
  };
});
const tick = (ms) => page.clock.runFor(ms);
const state = () => page.evaluate(() => ({ ready: journeyState.ready, gate: journeyState.gate, count: journeyState.acceptedFiles.length, order: journeyState.flowOrder, sources: journeyState.items.map((x) => x.poem.source) }));
const select = async (files) => {
  await page.locator("#quietMomentInput").setInputFiles(files);
  await page.waitForFunction(() => !isSelectingFiles);
};
const reset = async (mode) => {
  await page.evaluate((mode) => { resetJourneyToStart(); window.__calls = []; window.__mode = mode; }, mode);
  await tick(1200);
};
const saveCanvas = async (name) => {
  const download = page.waitForEvent("download");
  await page.locator(".take-one-action").click();
  const path = `${output}/${name}.png`;
  await (await download).saveAs(path);
  await page.waitForFunction(() => journeyState.takeOneCompleted);
  const png = await readFile(path);
  assert.deepEqual(png.subarray(0, 8), Buffer.from("89504e470d0a1a0a", "hex"));
  assert.equal(png.readUInt32BE(16), 1080);
  assert.equal(png.readUInt32BE(20), 1920);
};
const traceTransition = () => page.evaluate(() => {
  window.__transitionFrames = [];
  const sample = () => {
    window.__transitionFrames.push({
      top: lane.scrollTop, index: journeyState.currentIndex,
      gate: journeyState.gate, ready: journeyState.ready,
      jumping: isProgrammaticLaneJump,
    });
    window.__transitionFrame = requestAnimationFrame(sample);
  };
  sample();
});
const assertDirectTransition = async () => {
  const frames = await page.evaluate(() => {
    cancelAnimationFrame(window.__transitionFrame);
    return window.__transitionFrames;
  });
  assert.ok(frames[0].top > 0, "transition starts at the last card");
  assert.ok(frames.every((frame) => frame.top === 0 || frame.top === frames[0].top), "no intermediate scroll positions");
  assert.ok(frames.every((frame) => frame.index === 0 || frame.index === 6), "no intermediate current cards");
  assert.equal(frames.at(-1).top, 0);
  assert.equal(frames.at(-1).index, 0);
  assert.equal(frames.at(-1).jumping, false);
  assert.equal(await page.evaluate(() => lane.classList.contains("is-instant-jump") || document.body.classList.contains("is-resetting-journey")), false);
  assert.equal(await page.evaluate(() => getComputedStyle(lane).scrollSnapType), "y mandatory");
  return frames;
};

async function assertConsentLayout(page, banner, label) {
  const panel = await banner.boundingBox();
  assert.ok(panel, `${label}: consent panel is visible`);
  const { width, height } = page.viewportSize();
  assert.ok(panel.x >= 0 && panel.x + panel.width <= width && panel.y >= 0 && panel.y + panel.height <= height,
    `${label}: the full consent panel fits within the viewport`);
  for (const locator of await page.locator("#journeyEntry, .site-about-nav a").all()) {
    const box = await locator.boundingBox();
    assert.ok(box, `${label}: CTA and links are visible`);
    assert.ok(panel.x + panel.width <= box.x || box.x + box.width <= panel.x ||
      panel.y + panel.height <= box.y || box.y + box.height <= panel.y, `${label}: consent overlaps a control`);
    assert.ok(box.y >= 0 && box.y + box.height <= height, `${label}: control is outside the viewport`);
    assert.equal(await locator.evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }), true, `${label}: the center of the control is reachable`);
  }
}

async function verifyConsent() {
  // Use the actual production consent rules with local assets and a stub tag.
  const origin = "https://japanmemorylane.com";
  for (const [width, height] of [[390, 844], [1280, 720]]) {
    const consentContext = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce" });
    const analyticsRequests = [];
    await consentContext.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === "www.googletagmanager.com") {
        analyticsRequests.push(url.pathname);
        return route.fulfill({ contentType: "application/javascript", body: "" });
      }
      if (url.origin !== origin || url.pathname.startsWith("/api/")) return route.abort();
      const response = await route.fetch({ url: new URL(url.pathname, baseURL).href });
      return route.fulfill({ response });
    });
    try {
      const consentPage = await consentContext.newPage();
      const banner = consentPage.locator("#market-observer-consent-banner");
      const settings = consentPage.getByRole("button", { name: "解析設定" });
      const assertAnalyticsBlocked = async (reason) => {
        const status = await consentPage.evaluate(() => MarketObserver.getStatus());
        assert.ok(status.blockedReasons.includes(reason));
        assert.equal(status.gtagCallCount, 0);
        assert.equal(status.sentEventCount, 0);
      };

      await consentPage.goto(origin);
      await assertAnalyticsBlocked("consent_unknown");
      await assertConsentLayout(consentPage, banner, `${width}×${height} initial`);
      await consentPage.locator("#journeyEntry").focus();
      await consentPage.keyboard.press("Tab");
      assert.equal(await consentPage.evaluate(() => document.activeElement.getAttribute("href")), "/about/");
      await Promise.all([
        consentPage.waitForEvent("load"),
        banner.getByRole("button", { name: "許可しない" }).click(),
      ]);
      assert.equal(await banner.count(), 0);
      await assertAnalyticsBlocked("consent_denied");
      await settings.press("Enter");
      assert.equal(await settings.getAttribute("aria-expanded"), "true");
      assert.equal(await consentPage.evaluate(() => document.activeElement.dataset.action), "allow");
      await assertConsentLayout(consentPage, banner, `${width}×${height} reopened`);
      await consentPage.keyboard.press("Escape");
      assert.equal(await banner.count(), 0);
      assert.equal(await settings.getAttribute("aria-expanded"), "false");
      assert.equal(await settings.evaluate((element) => element === document.activeElement), true);
      assert.deepEqual(analyticsRequests, []);

      await consentPage.evaluate(() => localStorage.removeItem(MarketObserverConsent.storageKey));
      await consentPage.goto(`${origin}/en/about/`);
      assert.equal(await banner.getAttribute("lang"), "en");
      assert.equal(await banner.getByRole("heading").textContent(), "About usage analytics");
      assert.equal(await banner.getByRole("button", { name: "Do not allow" }).count(), 1);
      assert.equal(await banner.getByRole("link", { name: "Learn more" }).getAttribute("href"), "/colophon/#analytics-en");
      await banner.getByRole("link", { name: "Learn more" }).click();
      await consentPage.waitForURL(`${origin}/colophon/#analytics-en`);
      assert.equal(await consentPage.locator("#analytics-en").evaluate((heading) => heading.closest("[lang]").lang), "en");
      assert.deepEqual(analyticsRequests, []);

      await consentPage.goto(`${origin}/en/about/`);
      await Promise.all([consentPage.waitForEvent("load"), banner.getByRole("button", { name: "Allow", exact: true }).click()]);
      assert.deepEqual(analyticsRequests, ["/gtag/js"]);
      assert.equal(await consentPage.evaluate(() => MarketObserver.getStatus().sentEventCount), 1);

      await consentPage.addInitScript(() => Object.defineProperty(navigator, "globalPrivacyControl", { value: true }));
      await consentPage.reload();
      assert.equal(await banner.count(), 0);
      await assertAnalyticsBlocked("global_privacy_control");
      await consentPage.getByRole("button", { name: "Analytics settings" }).click();
      assert.equal(await banner.getByRole("button", { name: "Allow", exact: true }).isDisabled(), true);
      assert.deepEqual(analyticsRequests, ["/gtag/js"]);
    } finally {
      await consentContext.close();
    }
    console.log(`PASS: unobstructed initial and reopened consent, keyboard focus, English, opt-in and GPC; ${width}×${height}`);
  }
}
try {
  await verifyConsent();
  await page.goto(baseURL);
  await page.clock.install();
  await tick(800);
  // Sample dwell and the bridge's real file chooser event.
  await page.evaluate(() => { lane.scrollTo({ top: lane.scrollHeight, behavior: "instant" }); updateAfterSettle(); });
  await tick(2400);
  assert.equal(await page.locator("#sampleJourneyBridge").evaluate((e) => e.classList.contains("is-visible")), true);
  assert.equal(await page.locator(".journey-star, .water-memory, .take-one-action").count(), 0);
  await page.waitForFunction(() => tanzakuItems[6].querySelector("img").complete && tanzakuItems[6].querySelector("img").naturalWidth > 0);
  await page.screenshot({ path: `${output}/sample-390.png`, animations: "disabled" });
  const chooser = page.waitForEvent("filechooser");
  await page.locator("#sampleJourneyBridge").click();
  await (await chooser).setFiles(fixtures.slice(0, 3));
  await page.waitForFunction(() => !isSelectingFiles);
  assert.equal((await state()).count, 3);
  await page.locator("#journeyBack").click();
  await tick(1200);
  assert.equal((await state()).count, 0);
  assert.equal(await page.evaluate(() => window.__urls.size), 0);
  assert.equal(await page.evaluate(() => document.activeElement.id), "sampleJourneyBridge");
  await reset("success");
  await select([{ name: "valid.jpg", mimeType: "image/jpeg", buffer: await readFile(fixtures[0]) }, { name: "bad.heic", mimeType: "image/heic", buffer: Buffer.from("not an image") }]);
  assert.equal((await state()).count, 1);
  assert.match(await page.locator("#journeyStatus").textContent(), /別の一枚を/);
  await page.screenshot({ path: `${output}/invalid-390.png`, animations: "disabled" });
  await page.keyboard.press("Escape");
  await tick(1200);
  assert.equal((await state()).gate, "idle");

  // No new picker on the handling link; keyboard focus remains inside the gate.
  await page.evaluate(() => showJourneyGate());
  await page.locator("#journeyBack").focus();
  await page.keyboard.press("Tab");
  assert.match(await page.evaluate(() => document.activeElement.href), /colophon\/#photo-handling/);
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.id), "journeyPick");
  await page.keyboard.press("Escape");

  // Staggered starts, optimized reuse, neutral isolated fallback, immutable order.
  await reset("partial");
  await page.evaluate(() => { lane.scrollTo({ top: lane.scrollHeight, behavior: "instant" }); updateAfterSettle(); });
  await tick(2400);
  await traceTransition();
  const journeyChooser = page.waitForEvent("filechooser");
  await page.locator("#sampleJourneyBridge").click();
  await (await journeyChooser).setFiles([]);
  await select([...fixtures, ...fixtures.slice(0, 2)]);
  assert.equal((await state()).count, 7);
  assert.equal((await state()).ready, false);
  await tick(12000);
  assert.equal((await state()).ready, true);
  const entryFrames = await assertDirectTransition();
  assert.ok(entryFrames.filter((frame) => frame.ready && frame.gate === "hidden").every((frame) => frame.top === 0), "gate closes only at the first card");
  assert.equal(await page.evaluate(() => getComputedStyle(lane).scrollBehavior), "smooth");
  assert.equal((await state()).sources.filter((s) => s === "fallback").length, 1);
  const details = await page.evaluate(() => ({
    count: window.__calls.length,
    gaps: window.__calls.slice(1).map((call, i) => call.time - window.__calls[i].time),
    optimized: journeyState.items.every((item) => item.file === item.optimizedFile && item.file.type === "image/jpeg"),
    lines: journeyState.items.map((item) => item.poem.japanese.length),
    english: tanzakuItems[0].querySelector(".en-poem").textContent,
  }));
  assert.equal(details.count, 7);
  assert.ok(details.gaps.every((gap) => gap >= 1490 && gap <= 1510));
  assert.equal(details.optimized, true);
  assert.deepEqual(details.lines, Array(7).fill(3));
  assert.equal(details.english.includes("\\n"), false);
  const order = (await state()).order;
  await tick(32000);
  assert.deepEqual((await state()).order, order);

  for (const [width, height] of [[1280, 900], [390, 700], [360, 640], [320, 568], [700, 390]]) {
    await page.setViewportSize({ width, height });
    await tick(300);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: `${output}/journey-${width}.png`, animations: "disabled" });
  }
  await page.setViewportSize({ width: 390, height: 700 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => { lane.scrollTo({ top: lane.scrollHeight, behavior: "instant" }); updateAfterSettle(); });
  await tick(5000);
  assert.equal(await page.locator(".take-one-action").count(), 1);
  // Desktop download succeeds and the 15-second return delay is unchanged.
  await page.setViewportSize({ width: 1280, height: 900 });
  await saveCanvas("take-one");
  await tick(14000);
  assert.equal(await page.locator(".return-journey-action").count(), 0);
  await tick(1100);
  assert.equal(await page.locator(".return-journey-action").count(), 1);
  await tick(46000);
  assert.equal((await state()).ready, true);
  await page.evaluate(() => { lane.scrollTo({ top: lane.scrollHeight, behavior: "instant" }); updateAfterSettle(); });
  await tick(300);
  await traceTransition();
  await page.locator(".return-journey-action").click();
  await tick(1300);
  await assertDirectTransition();
  assert.equal((await state()).ready, false);
  assert.equal(await page.evaluate(() => window.__urls.size), 0);

  // A second journey with all seven generated poems can export too.
  await reset("success");
  await select(fixtures);
  await tick(12000);
  assert.equal((await state()).ready, true);
  assert.deepEqual((await state()).sources, Array(7).fill("api"));
  await page.evaluate(() => { lane.scrollTo({ top: lane.scrollHeight, behavior: "instant" }); updateAfterSettle(); });
  await tick(5000);
  await saveCanvas("take-one-success");

  // Both atomic scene changes at desktop/mobile widths, with either motion preference.
  for (const width of [1280, 390]) {
    for (const reducedMotion of ["no-preference", "reduce"]) {
      await page.setViewportSize({ width, height: 700 });
      await page.emulateMedia({ reducedMotion });
      await reset("success");
      await page.evaluate(() => { lane.scrollTo({ top: lane.scrollHeight, behavior: "instant" }); updateAfterSettle(); });
      await tick(200);
      await traceTransition();
      await select(fixtures);
      await tick(12000);
      await assertDirectTransition();
      assert.equal(await page.evaluate(() => journeyState.starShown), false);
      await page.screenshot({ path: `${output}/transition-${width}-${reducedMotion}.png`, animations: "disabled" });
      await page.evaluate(() => { lane.scrollTo({ top: lane.scrollHeight, behavior: "instant" }); updateAfterSettle(); });
      await tick(200);
      await traceTransition();
      await page.evaluate(() => resetJourneyToStart());
      await tick(3000);
      await assertDirectTransition();
      assert.equal(await page.locator(".journey-star, .water-memory, .take-one-action").count(), 0);
    }
  }

  // Cancel in-flight generation; no stale work or URLs in the next round.
  await reset("timeout");
  await select(fixtures);
  await tick(4000);
  await page.keyboard.press("Escape");
  const cancelledCalls = await page.evaluate(() => window.__calls.length);
  await tick(40000);
  assert.equal((await state()).ready, false);
  assert.equal(await page.evaluate(() => window.__calls.length), cancelledCalls);
  assert.equal(await page.evaluate(() => window.__urls.size), 0);

  await reset("timeout");
  await select(fixtures);
  await tick(31000);
  assert.equal((await state()).ready, true);
  assert.deepEqual((await state()).sources, Array(7).fill("fallback"));
  assert.equal(await page.evaluate(() => new Set(journeyState.items.map((i) => i.poem.japanese.join(""))).size), 7);
  assert.equal(await page.evaluate(() => activePoemControllers.size), 0);
  assert.ok(await page.evaluate(() => window.__calls.every((call) => call.aborted)));

  for (const mode of ["partial-timeout", "body-timeout", "schema"]) {
    await reset(mode);
    await select(fixtures);
    await tick(31000);
    assert.equal((await state()).ready, true);
    assert.equal((await state()).sources.filter((s) => s === "api").length, mode === "partial-timeout" ? 1 : 0);
    if (mode === "schema") assert.equal(await page.evaluate(() => window.__calls.length), 7);
  }

  // Encoding failure is isolated; a decoded image can still be displayed.
  await reset("success");
  await page.evaluate(() => {
    window.__toBlob = HTMLCanvasElement.prototype.toBlob;
    let failed = false;
    HTMLCanvasElement.prototype.toBlob = function(callback, type, quality) {
      if (!failed && type === "image/jpeg") { failed = true; callback(null); return; }
      return window.__toBlob.call(this, callback, type, quality);
    };
  });
  await select(fixtures);
  await tick(11000);
  assert.equal((await state()).ready, true);
  assert.equal((await state()).sources.filter((s) => s === "fallback").length, 1);
  assert.equal(await page.evaluate(() => window.__calls.length), 6);
  await page.evaluate(() => { HTMLCanvasElement.prototype.toBlob = window.__toBlob; });

  await reset("retry");
  await select(fixtures);
  await tick(11000);
  assert.equal((await state()).ready, true);
  assert.equal(await page.evaluate(() => window.__calls.length), 8);
  assert.equal((await state()).sources.every((s) => s === "api"), true);
  await reset("offline");
  await select(fixtures);
  await tick(11000);
  assert.equal((await state()).ready, true);
  assert.equal(await page.evaluate(() => window.__calls.length), 14);

  for (const path of ["/colophon/", "/about/", "/en/about/", "/api/health"]) {
    const response = await page.goto(`${baseURL}${path}`);
    assert.equal(response.status(), 200);
  }
  const mobile = await browser.newContext({ viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true });
  const mobilePage = await mobile.newPage();
  await mobilePage.goto(baseURL);
  const shareResults = await mobilePage.evaluate(async () => {
    const results = [];
    Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
    for (const name of ["AbortError", "NotAllowedError", "success"]) {
      Object.defineProperty(navigator, "share", { configurable: true, value: async () => {
        if (name !== "success") throw new DOMException("cancel", name);
      } });
      results.push(await shareOrSaveBlob(new Blob(["test"], { type: "image/png" }), "test.png"));
    }
    return { desktop: isLikelyDesktopDevice(), results };
  });
  assert.equal(shareResults.desktop, false);
  assert.deepEqual(shareResults.results, [false, false, true]);
  await mobile.close();
  assert.deepEqual(escapedPoemRequests, []);
  assert.deepEqual(failures, []);
  console.log("PASS: bridge, invalid decode, cancel, seven staged requests, optimized reuse, partial/offline/timeout/retry, immutable order, export/return, viewports, reduced motion, pages.");
} finally {
  await browser.close();
}
