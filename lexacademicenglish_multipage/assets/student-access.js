(function () {
  "use strict";
  var storageKey = "fex_student_access_token_v1";
  var currentUrl = new URL(window.location.href);
  var fragment = new URLSearchParams(currentUrl.hash.replace(/^#/, ""));
  var supplied = fragment.get("access") || currentUrl.searchParams.get("access");
  if (supplied && /^[a-f0-9]{64}$/i.test(supplied)) {
    try { window.sessionStorage.setItem(storageKey, supplied.toLowerCase()); } catch (_) {}
    fragment.delete("access");
    currentUrl.searchParams.delete("access");
    var cleanHash = fragment.toString();
    window.history.replaceState({}, document.title, currentUrl.pathname + currentUrl.search + (cleanHash ? "#" + cleanHash : ""));
  }
  var nativeFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var requestUrl;
    try { requestUrl = new URL(typeof input === "string" ? input : input.url, window.location.href); }
    catch (_) { return nativeFetch(input, init); }
    var protectedPath = requestUrl.origin === window.location.origin && (
      requestUrl.pathname.indexOf("/students/api/") === 0 ||
      requestUrl.pathname === "/students/retail/submit" ||
      requestUrl.pathname === "/api/chapter-3-submit"
    );
    if (!protectedPath) return nativeFetch(input, init);
    var token = "";
    try { token = window.sessionStorage.getItem(storageKey) || ""; } catch (_) {}
    var headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init && init.headers ? init.headers : undefined).forEach(function (value, key) { headers.set(key, value); });
    if (token) headers.set("X-Student-Access-Token", token);
    return nativeFetch(input, Object.assign({}, init || {}, { headers: headers, credentials: "same-origin" }));
  };
  window.FexStudentAccess = {
    hasLink: function () { try { return !!window.sessionStorage.getItem(storageKey); } catch (_) { return false; } },
    clear: function () { try { window.sessionStorage.removeItem(storageKey); } catch (_) {} }
  };
})();
