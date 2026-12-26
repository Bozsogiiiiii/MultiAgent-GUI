"use strict";

(function () {
  const STORAGE_KEY = "agentorium.lang";
  const LANGUAGES = [
    { code: "en", label: "English", locale: "en-US" },
    { code: "hu", label: "Magyar", locale: "hu-HU" },
    { code: "de", label: "Deutsch", locale: "de-DE" },
    { code: "es", label: "Español", locale: "es-ES" },
    { code: "fr", label: "Français", locale: "fr-FR" },
  ];
  const messages = window.I18N_MESSAGES || (window.I18N_MESSAGES = {});
  const listeners = [];

  function stored() {
    try {
      return window.localStorage.getItem(STORAGE_KEY);
    } catch (err) {
      return null;
    }
  }

  function supported(code) {
    return LANGUAGES.some((entry) => entry.code === code);
  }

  let current = supported(stored()) ? stored() : "en";

  function has(key) {
    return Boolean(
      (messages[current] && key in messages[current]) || (messages.en && key in messages.en)
    );
  }

  function t(key, params) {
    const table = messages[current] || {};
    let text = key in table ? table[key] : (messages.en || {})[key];
    if (text === undefined) return key;
    if (params) {
      text = text.replace(/\{(\w+)\}/g, (match, name) =>
        params[name] === undefined ? match : String(params[name])
      );
    }
    return text;
  }

  function apply(root) {
    const scope = root || document;
    const each = (attr, fn) => {
      scope.querySelectorAll("[" + attr + "]").forEach((el) => {
        const key = el.getAttribute(attr);
        if (has(key)) fn(el, t(key));
      });
    };
    each("data-i18n", (el, text) => {
      el.textContent = text;
    });
    each("data-i18n-title", (el, text) => el.setAttribute("title", text));
    each("data-i18n-placeholder", (el, text) => el.setAttribute("placeholder", text));
    each("data-i18n-aria-label", (el, text) => el.setAttribute("aria-label", text));
  }

  function setLanguage(code) {
    if (!supported(code) || code === current) return;
    current = code;
    try {
      window.localStorage.setItem(STORAGE_KEY, code);
    } catch (err) {
      current = code;
    }
    document.documentElement.lang = code;
    apply();
    listeners.forEach((fn) => fn(code));
  }

  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY && supported(event.newValue)) setLanguage(event.newValue);
  });

  window.I18N = {
    languages: LANGUAGES,
    t,
    has,
    apply,
    setLanguage,
    onChange: (fn) => listeners.push(fn),
    get language() {
      return current;
    },
    get locale() {
      return LANGUAGES.find((entry) => entry.code === current).locale;
    },
  };

  document.documentElement.lang = current;
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => apply());
  } else {
    apply();
  }
})();
