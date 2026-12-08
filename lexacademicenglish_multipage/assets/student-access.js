(function () {
  "use strict";
  var storageKey = "fex_student_access_tokens_v1";

  function readTokens() {
    try {
      var value = JSON.parse(window.sessionStorage.getItem(storageKey) || "{}");
      return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch (_) {
      return {};
    }
  }

  function saveToken(courseId, token) {
    var tokens = readTokens();
    tokens[courseId] = token.toLowerCase();
    try { window.sessionStorage.setItem(storageKey, JSON.stringify(tokens)); } catch (_) {}
  }

  var currentUrl = new URL(window.location.href);
  var fragment = new URLSearchParams(currentUrl.hash.replace(/^#/, ""));
  var supplied = fragment.get("access") || currentUrl.searchParams.get("access");
  var suppliedCourse = fragment.get("course") || currentUrl.searchParams.get("course");
  if (supplied) {
    if (/^[a-f0-9]{64}$/i.test(supplied) && /^[a-z0-9-]{2,80}$/.test(suppliedCourse || "")) {
      saveToken(suppliedCourse, supplied);
    }
    // Always remove one-time credentials from the address bar, including obsolete
    // wildcard links that no longer carry a course identifier.
    fragment.delete("access");
    fragment.delete("course");
    currentUrl.searchParams.delete("access");
    currentUrl.searchParams.delete("course");
    var cleanHash = fragment.toString();
    window.history.replaceState({}, document.title, currentUrl.pathname + currentUrl.search + (cleanHash ? "#" + cleanHash : ""));
  }

  function courseForRequest(requestUrl, bodyText) {
    var path = requestUrl.pathname;
    if (
      path === "/students/api/progress" ||
      path === "/students/api/chapter-3-submit" ||
      path === "/students/retail/submit" ||
      path === "/api/chapter-3-submit"
    ) return "retail-business-english";

    if (path === "/students/api/homework") {
      try {
        var body = JSON.parse(bodyText || "{}");
        if (body.department === "Retail Business English") return "retail-business-english";
        if (body.department === "Electrical & Electronics Engineering") return "engineering-english";
      } catch (_) {}
    }
    return null;
  }

  var nativeFetch = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    var requestUrl;
    try { requestUrl = new URL(typeof input === "string" ? input : input.url, window.location.href); }
    catch (_) { return nativeFetch(input, init); }

    var protectedPath = requestUrl.origin === window.location.origin && (
      requestUrl.pathname.indexOf("/students/api/") === 0 ||
      requestUrl.pathname === "/students/retail/submit" ||
      requestUrl.pathname === "/api/chapter-3-submit"
    );
    if (!protectedPath) return nativeFetch(input, init);

    var bodyText = init && typeof init.body === "string" ? init.body : "";
    if (!bodyText && input instanceof Request) {
      try { bodyText = await input.clone().text(); } catch (_) {}
    }
    var courseId = courseForRequest(requestUrl, bodyText);
    var token = "";
    if (courseId) {
      var tokens = readTokens();
      token = typeof tokens[courseId] === "string" ? tokens[courseId] : "";
    }

    var headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init && init.headers ? init.headers : undefined).forEach(function (value, key) { headers.set(key, value); });
    if (token) headers.set("X-Student-Access-Token", token);
    return nativeFetch(input, Object.assign({}, init || {}, { headers: headers, credentials: "same-origin" }));
  };

  window.FexStudentAccess = {
    hasLink: function () { return Object.keys(readTokens()).length > 0; },
    getToken: function (courseId) {
      var tokens = readTokens();
      return typeof tokens[courseId] === "string" ? tokens[courseId] : "";
    },
    clear: function () { try { window.sessionStorage.removeItem(storageKey); } catch (_) {} }
  };
})();
