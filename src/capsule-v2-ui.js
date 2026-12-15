(() => {
  "use strict";
  if (window.ccCapsuleV2UiLoaded) return;
  window.ccCapsuleV2UiLoaded = true;

  const storageKey = "cc-ui-nav-collapsed";
  const readCollapsed = () => {
    try { return localStorage.getItem(storageKey) === "1"; } catch { return false; }
  };
  const saveCollapsed = value => {
    try { localStorage.setItem(storageKey, value ? "1" : "0"); } catch { /* visual preference only */ }
  };

  function labelNavigation() {
    const nav = document.getElementById("nav");
    if (!nav) return;
    nav.querySelectorAll(":scope button[data-page]").forEach(button => {
      if (!button.querySelector(".nav-label")) {
        const text = [...button.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join(" ").trim();
        if (text) {
          [...button.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).forEach(node => node.remove());
          const label = document.createElement("span");
          label.className = "nav-label";
          label.textContent = text;
          const count = button.querySelector(".count");
          button.insertBefore(label, count || null);
        }
      }
      const label = button.querySelector(".nav-label")?.textContent?.trim();
      if (label) {
        button.setAttribute("aria-label", label);
        button.title = label;
      }
    });
  }

  function initialize() {
    const button = document.getElementById("sidebarToggle");
    if (!button) return;
    const setCollapsed = collapsed => {
      document.body.classList.toggle("cc-nav-collapsed", collapsed);
      button.setAttribute("aria-expanded", String(!collapsed));
      button.setAttribute("aria-label", collapsed ? "Développer la navigation" : "Réduire la navigation");
      button.title = collapsed ? "Développer la navigation" : "Réduire la navigation";
      saveCollapsed(collapsed);
    };
    setCollapsed(readCollapsed());
    button.addEventListener("click", () => setCollapsed(!document.body.classList.contains("cc-nav-collapsed")));
    labelNavigation();
    const nav = document.getElementById("nav");
    if (nav && "MutationObserver" in window) {
      const observer = new MutationObserver(labelNavigation);
      observer.observe(nav, { childList: true, subtree: true });
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initialize, { once: true });
  else initialize();
})();
