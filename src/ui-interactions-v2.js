// Presentation and keyboard handling for the existing shared modal.
(() => {
  const overlay = document.getElementById("modalbg");
  if (!overlay) return;
  const dialog = overlay.querySelector(".modal");
  const close = overlay.querySelector("#closeModal");
  let fieldNumber = 0;
  if (close) {
    close.type = "button";
    close.setAttribute("aria-label", "Fermer");
  }
  const linkLabels = () => {
    dialog.querySelectorAll(".field > label").forEach(label => {
      const field = label.nextElementSibling;
      if (!field?.matches("input,select,textarea") || label.htmlFor) return;
      if (field.id) { label.htmlFor = field.id; return; }
      let id;
      do { id = "cc-ui-field-" + (++fieldNumber); } while (document.getElementById(id));
      field.id = id;
      label.htmlFor = id;
    });
  };
  let opener = null, wasOpen = false;
  const visible = el => !!el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
  const focusable = () => [...dialog.querySelectorAll(
    'button:not([disabled]),a[href],input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'
  )].filter(visible);
  new MutationObserver(() => {
    const isOpen = overlay.classList.contains("open");
    if (isOpen === wasOpen) return;
    wasOpen = isOpen;
    if (isOpen) {
      opener = document.activeElement;
      linkLabels();
      const first = [...dialog.querySelectorAll("input,select,textarea")].find(el => !el.disabled && visible(el));
      (first || close)?.focus({preventScroll:true});
    } else {
      if (opener?.isConnected && visible(opener)) opener.focus({preventScroll:true});
      opener = null;
    }
  }).observe(overlay, {attributes:true, attributeFilter:["class"]});
  document.addEventListener("keydown", event => {
    if (!wasOpen || document.querySelector("dialog[open]")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close?.click(); // Keep the existing close and reset behavior.
    } else if (event.key === "Tab") {
      const items = focusable(), first = items[0], last = items.at(-1);
      if (!first) { event.preventDefault(); return; }
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  });
})();

// The journal uses a custom dialog rather than the browser's <dialog>.
(() => {
  let current = null, opener = null, pendingOpener = null;
  const selector = "#ccQuestModal .qj-dialog";
  const items = dialog => [...dialog.querySelectorAll(
    'button:not([disabled]),a[href],input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'
  )].filter(el => el.getClientRects().length);
  document.addEventListener("click", event => {
    if (current) return;
    const button = event.target.closest("#screen-quests button");
    const attribute = button && [...button.attributes].find(a => a.name.startsWith("data-q-"));
    pendingOpener = button ? {
      element: button,
      selector: attribute ? '#screen-quests [' + attribute.name + '="' + CSS.escape(attribute.value) + '"]' : null
    } : null;
  }, true);
  new MutationObserver(records => {
    if (!records.some(r => r.target.id === "ccQuestModal" ||
      [...r.addedNodes, ...r.removedNodes].some(n => n.id === "ccQuestModal"))) return;
    const next = document.querySelector(selector);
    if (next === current) return;
    if (next) {
      if (!current) {
        opener = pendingOpener || {element:document.activeElement};
        pendingOpener = null;
      }
      const title = next.querySelector("h2");
      if (title) next.setAttribute("aria-label", title.textContent);
      current = next;
      (next.querySelector("[data-q-close]") || items(next)[0])?.focus({preventScroll:true});
    } else {
      current = null;
      const target = opener?.element?.isConnected ? opener.element :
        (opener?.selector ? document.querySelector(opener.selector) : null);
      if (target?.getClientRects().length) target.focus({preventScroll:true});
      opener = null;
    }
  }).observe(document.body, {childList:true, subtree:true});
  document.addEventListener("keydown", event => {
    if (!current || document.querySelector("dialog[open],#modalbg.open")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      current.querySelector("[data-q-close]")?.click();
    } else if (event.key === "Tab") {
      const list = items(current), first = list[0], last = list.at(-1);
      if (!first) { event.preventDefault(); return; }
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  });
})();
