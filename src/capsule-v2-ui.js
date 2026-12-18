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
    const sidebar = document.getElementById("sidebar");
    const compact = window.matchMedia("(max-width: 900px)");
    if (sidebar) {
      const close = document.createElement("button");
      close.type = "button";
      close.className = "cc-compact-nav-close";
      close.textContent = "Fermer la navigation";
      close.addEventListener("click", () => { sidebar.classList.remove("open"); button.focus(); });
      sidebar.prepend(close);
      document.addEventListener("click", event => {
        if (compact.matches && sidebar.classList.contains("open") &&
            !sidebar.contains(event.target) && !button.contains(event.target)) sidebar.classList.remove("open");
      });
      document.addEventListener("keydown", event => {
        if (event.key === "Escape" && compact.matches && sidebar.classList.contains("open")) {
          sidebar.classList.remove("open"); button.focus();
        }
      });
    }
    const describe = expanded => {
      button.setAttribute("aria-controls", "sidebar");
      button.setAttribute("aria-expanded", String(expanded));
      if (sidebar) sidebar.inert = compact.matches && !expanded;
      button.setAttribute("aria-label", expanded ? "Réduire la navigation" : "Développer la navigation");
      button.title = expanded ? "Réduire la navigation" : "Développer la navigation";
    };
    const setCollapsed = (collapsed, persist = true) => {
      document.body.classList.toggle("cc-nav-collapsed", collapsed);
      describe(!collapsed);
      if (persist) saveCollapsed(collapsed);
    };
    const updateLayout = () => {
      sidebar?.classList.remove("open");
      if (compact.matches) {
        document.body.classList.remove("cc-nav-collapsed");
        describe(false);
      } else setCollapsed(readCollapsed(), false);
    };
    updateLayout();
    button.addEventListener("click", () => {
      if (compact.matches && sidebar) {
        const expanded = sidebar.classList.toggle("open");
        describe(expanded);
      } else setCollapsed(!document.body.classList.contains("cc-nav-collapsed"));
    });
    compact.addEventListener("change", updateLayout);
    if (sidebar && "MutationObserver" in window) {
      new MutationObserver(() => {
        if (compact.matches) describe(sidebar.classList.contains("open"));
      }).observe(sidebar, { attributes: true, attributeFilter: ["class"] });
    }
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
