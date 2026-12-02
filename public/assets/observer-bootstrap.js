(function () {
  "use strict";

  const projectId = "japanmemorylane";
  const runtime = window.MarketObserverRuntimePackage;
  const observer = window.MarketObserver;
  const profile = runtime?.profiles?.[projectId];

  if (!runtime || !observer || !profile) return;
  if (profile.transport_policy !== "no_send") {
    const isAbout = document.body.classList.contains("about-page");
    const isColophon = document.body.classList.contains("colophon-page");
    const locale = isAbout && document.documentElement.lang === "en" ? "en" : "ja";
    const containerSelector = isAbout ? ".about-intro" : isColophon ? ".colophon" : ".site-foot";
    window.MarketObserverConsent?.mount({
      locale,
      privacyUrl: locale === "en" ? "/colophon/#analytics-en" : "/colophon/#analytics-ja",
      presentation: "quiet",
      containerSelector,
      settingsContainerSelector: isAbout || isColophon ? containerSelector : ".site-about-nav",
    });
  }
  observer.init({
    projectId,
    measurementId: profile.measurement_id,
    profile,
    profileHash: runtime.profileHashes[projectId],
    runtimeSchema: runtime.runtimeSchema,
    runtimeSchemaHash: runtime.runtimeSchemaHash,
  });
  observer.trackPageView();
})();

