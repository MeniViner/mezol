(() => {
  "use strict";
  const measurement = "G-GFBJXQ6C4T";
  const key = "mezol:visitor-measurement:v1";
  const allowedSite = location.protocol === "https:" &&
    ["me-zol.web.app", "me-zol.firebaseapp.com"].includes(location.hostname);
  if (!allowedSite) return;

  const privacySignal = () =>
    navigator.globalPrivacyControl === true ||
    [navigator.doNotTrack, window.doNotTrack].some((v) => v === "1" || v === "yes");
  function preference() {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  const canMeasure = () => !privacySignal() && preference() === "yes";
  const isShop = (url) =>
    ["/", "/index.html", "/live", "/live/", "/live/index.html"].includes(url.pathname);

  if (location.pathname === "/visit-meter.html") {
    if (parent === window || !canMeasure()) return;
    let phone;
    try {
      if (parent.location.origin !== location.origin || !isShop(parent.location)) return;
      phone = parent.document.querySelector("#phone");
    } catch {
      return;
    }
    if (!phone) return;
    // The tag runs on a separate document. It cannot automatically observe shopper URLs,
    // searches or clicks. Only allow-listed screen names are reported by this integration.
    const titles = {
      home: "בית",
      pantry: "מזווה",
      today: "הרשימה שלי",
      build: "בניית רשימה",
      catalog: "קטלוג",
      item: "פרטי מוצר",
      import: "ייבוא",
      review: "בדיקת רשימה",
      match: "התאמת מוצר",
      offer: "הצעה",
      prefs: "העדפות",
      account: "חשבון",
      branches: "סניפים",
      routine: "תדירות קנייה",
      priority: "עדיפויות",
      source: "מקורות המחיר",
      compare: "השוואה",
      drivers: "השפעה על המחיר",
      plan: "תוכנית קנייה",
      gaps: "פערים",
      shop: "קנייה",
      shelf: "מדף",
      checkout: "סיום קנייה",
      history: "היסטוריה",
      receipt: "קבלה",
      adjustReceipt: "עדכון קנייה",
      welcome: "ברוך הבא",
      signin: "כניסה",
      code: "אימות",
    };
    function start() {
      const first = phone.dataset.view;
      if (!canMeasure() || !Object.hasOwn(titles, first)) return;
      waiting.disconnect();
      const address = (screen) => location.origin + "/#" + screen;
      const title = (screen) => "MeZol · " + titles[screen];
      // The tag reads its own document on startup. Give it only the public screen label.
      history.replaceState(null, "", address(first));
      document.title = title(first);
      window.dataLayer = [];
      function tag() {
        window.dataLayer.push(arguments);
      }
      tag("consent", "default", {
        analytics_storage: "granted",
        ad_storage: "denied",
        ad_user_data: "denied",
        ad_personalization: "denied",
      });
      tag("js", new Date());
      tag("config", measurement, {
        send_page_view: true,
        allow_google_signals: false,
        allow_ad_personalization_signals: false,
        cookie_domain: "none",
        page_referrer: "",
        page_location: address(first),
        page_title: title(first),
      });
      let previous = first;
      function report() {
        if (!canMeasure()) return;
        const screen = phone.dataset.view;
        if (!Object.hasOwn(titles, screen) || previous === screen) return;
        previous = screen;
        tag("event", "page_view", {
          send_to: measurement,
          page_location: address(screen),
          page_title: title(screen),
          page_referrer: "",
        });
      }
      const observer = new MutationObserver(report);
      observer.observe(phone, { attributes: true, attributeFilter: ["data-view"] });
      window.addEventListener("pagehide", () => observer.disconnect());
      window.addEventListener("pageshow", (event) => {
        if (event.persisted) {
          observer.observe(phone, { attributes: true, attributeFilter: ["data-view"] });
          report();
        }
      });
      const script = document.createElement("script");
      script.async = true;
      script.referrerPolicy = "no-referrer";
      script.src = "https://www.googletagmanager.com/gtag/js?id=" + measurement;
      report();
      document.head.append(script);
    }
    const waiting = new MutationObserver(start);
    waiting.observe(phone, { attributes: true, attributeFilter: ["data-view"] });
    start();
    return;
  }

  if (!isShop(location) || window.top !== window || !document.querySelector("#phone")) return;
  const menu = document.getElementById("navigation");
  const choice = document.createElement("section");
  choice.className = "visit-choice";
  choice.setAttribute("aria-labelledby", "visit-title");
  choice.innerHTML =
    '<div><strong id="visit-title">לאפשר מדידת ביקורים?</strong><p>Google Analytics יספור ביקורים ומסכים שנפתחו. תוכן הרשימות והקניות נשאר פרטי.</p></div>' +
    '<div class="visit-buttons"><button type="button" data-visit="yes">לאפשר</button><button type="button" data-visit="no">להמשיך בלי מדידה</button></div>';
  document.getElementById("header").after(choice);
  const settings = document.createElement("button");
  settings.type = "button";
  settings.className = "visit-settings";
  menu?.append(settings);
  let frame;
  function update() {
    const granted = canMeasure();
    if (granted && !frame) {
      frame = document.createElement("iframe");
      frame.hidden = true;
      frame.title = "מדידה מאושרת של ביקורים";
      frame.referrerPolicy = "no-referrer";
      frame.src = "/visit-meter.html";
      document.body.append(frame);
    } else if (!granted && frame) {
      if (frame.contentWindow) frame.contentWindow["ga-disable-" + measurement] = true;
      frame.remove();
      frame = null;
    }
    choice.hidden = privacySignal() || ["yes", "no"].includes(preference());
    settings.textContent = privacySignal()
      ? "מדידת ביקורים כבויה לפי הגדרת הדפדפן"
      : "מדידת ביקורים · " + (granted ? "פעילה" : "כבויה");
    settings.disabled = privacySignal();
  }
  settings.addEventListener("click", () => {
    menu?.close();
    choice.hidden = false;
    choice.querySelector("button").focus();
  });
  choice.addEventListener("click", (event) => {
    const value = event.target.closest("[data-visit]")?.dataset.visit;
    if (!["yes", "no"].includes(value)) return;
    try {
      localStorage.setItem(key, value);
    } catch {
      choice.hidden = true;
      return;
    }
    update();
    if (value === "no") {
      for (const name of ["_ga", "_ga_" + measurement.slice(2)]) {
        document.cookie = name + "=;Path=/;Max-Age=0;SameSite=Lax;Secure";
      }
    }
    document.querySelector("#header button")?.focus({ preventScroll: true });
  });
  window.addEventListener("storage", (event) => {
    if (event.key === key || event.key === null) update();
  });
  window.addEventListener("pageshow", update);
  update();
})();
