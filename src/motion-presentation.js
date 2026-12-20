// Présentation uniquement. Aucun appel réseau ni changement d’état métier.
(() => {
  "use strict";
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const fine = matchMedia("(hover: hover) and (pointer: fine)");
  document.documentElement.classList.add("cc-motion-ready");
  let mark = null, markAnimation = null;
  const clear = () => {
    markAnimation?.cancel();
    markAnimation = null;
    mark?.remove();
    mark = null;
  };
  const play = (element, frames) => {
    if (reduced.matches || !element?.animate) return;
    const animation = element.animate(frames, {
      duration: 340, easing: "cubic-bezier(.22,.8,.25,1)"
    });
    animation.finished.catch(() => {});
  };
  reduced.addEventListener("change", clear);
  addEventListener("scroll", clear, true);
  addEventListener("resize", clear);
  const tabSelector = "[data-performance-tab],[data-attendance-view],[data-p9-tab]";
  const tabAttribute = tab => tab.hasAttribute("data-performance-tab") ? "data-performance-tab" :
    tab.hasAttribute("data-attendance-view") ? "data-attendance-view" : "data-p9-tab";
  document.addEventListener("click", event => {
    const tab = event.target.closest(tabSelector);
    if (!tab || reduced.matches) return;
    const attribute = tabAttribute(tab);
    const selector = "[" + attribute + "]";
    const group = tab.parentElement;
    const previous = group?.querySelector(selector + '[aria-selected="true"],' + selector + ".active") || tab;
    const from = previous.getBoundingClientRect();
    const key = tab.getAttribute(attribute);
    clear();
    requestAnimationFrame(() => {
      if (reduced.matches) return;
      const current = [...document.querySelectorAll(selector)].find(el =>
        el.getAttribute(attribute) === key &&
        el.getBoundingClientRect().width > 0 &&
        (el.getAttribute("aria-selected") === "true" || el.classList.contains("active")));
      if (!current) return;
      const to = current.getBoundingClientRect();
      if (!to.width || !to.height || Math.abs(from.left - to.left) < 1) return;
      clear();
      mark = document.createElement("i");
      mark.className = "cc-motion-tab-mark";
      mark.setAttribute("aria-hidden", "true");
      document.body.append(mark);
      const frame = (left, width) => ({left: left + "px", top: (to.bottom - 3) + "px", width: width + "px"});
      Object.assign(mark.style, frame(to.left, to.width));
      markAnimation = mark.animate([
        frame(from.left, from.width),
        {...frame(Math.min(from.left, to.left), Math.max(from.right, to.right) - Math.min(from.left, to.left)), offset: .38},
        frame(to.left, to.width)
      ], {duration: 340, easing: "cubic-bezier(.22,.8,.25,1)"});
      markAnimation.finished.then(clear, () => {});
    });
  }, true);
  document.addEventListener("toggle", event => {
    const details = event.target;
    if (!details.matches?.(".synthesis-picker")) return;
    const menu = details.querySelector(".synthesis-picker-menu");
    if (!menu) return;
    details.classList.remove("cc-motion-open-up");
    if (!details.open) return;
    const anchor = details.querySelector("summary")?.getBoundingClientRect();
    const height = menu.getBoundingClientRect().height;
    const up = anchor && innerHeight - anchor.bottom < height + 12 && anchor.top > innerHeight - anchor.bottom;
    details.classList.toggle("cc-motion-open-up", !!up);
    menu.style.transformOrigin = up ? "bottom left" : "top left";
    play(menu, [{opacity: 0, transform: "translateY(" + (up ? 10 : -10) + "px) scale(.92)"}, {opacity: 1, transform: "none"}]);
  }, true);
  const wired = new WeakSet();
  document.addEventListener("pointerover", event => {
    if (event.pointerType !== "mouse" || !fine.matches || reduced.matches) return;
    const cta = event.target.closest("[data-q-create]");
    if (cta && !wired.has(cta)) {
      wired.add(cta);
      cta.classList.add("cc-motion-magnet");
      const face = document.createElement("span");
      face.className = "cc-motion-magnetic-face";
      while (cta.firstChild) face.append(cta.firstChild);
      cta.append(face);
      cta.addEventListener("pointermove", ev => {
        if (ev.pointerType !== "mouse" || reduced.matches) return;
        const rect = cta.getBoundingClientRect();
        cta.style.setProperty("--cc-mx", ((ev.clientX - rect.left - rect.width / 2) * .20) + "px");
        cta.style.setProperty("--cc-my", ((ev.clientY - rect.top - rect.height / 2) * .20) + "px");
      });
      cta.addEventListener("pointerleave", () => {
        cta.style.removeProperty("--cc-mx");
        cta.style.removeProperty("--cc-my");
      });
    }
    const card = event.target.closest(".qj-main");
    if (!card || wired.has(card)) return;
    wired.add(card);
    let previous = null, rest = 0, animation = null;
    const settle = () => {
      clearTimeout(rest);
      const from = card.style.transform;
      card.style.transform = "";
      if (from && !reduced.matches) {
        animation?.cancel();
        animation = card.animate([{transform: from}, {transform: "none"}], {duration: 230, easing: "ease-out"});
        animation.finished.catch(() => {});
      }
    };
    card.addEventListener("pointermove", ev => {
      if (ev.pointerType !== "mouse" || reduced.matches || !fine.matches) return;
      const now = performance.now(), dt = Math.max(8, now - (previous?.t || now));
      const velocity = previous ? (ev.clientX - previous.x) / dt : 0;
      previous = {x: ev.clientX, t: now};
      animation?.cancel();
      card.style.transform = "perspective(900px) rotateY(" + Math.max(-3.5, Math.min(3.5, velocity * 5)) + "deg)";
      clearTimeout(rest);
      rest = setTimeout(settle, 100);
    });
    card.addEventListener("pointerleave", () => { previous = null; settle(); });
  });
  // Réutilise le champ existant et ses gestionnaires de filtrage.
  const search = document.querySelector("#ccTaskSearch");
  const label = search?.closest("label.cc-task-search");
  if (search && label && !label.closest(".cc-motion-task-search")) {
    const shell = document.createElement("div");
    shell.className = "cc-motion-task-search";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cc-motion-search-toggle";
    button.setAttribute("aria-controls", search.id);
    button.innerHTML = '<svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/></svg><span class="cc-motion-search-state" aria-hidden="true"></span>';
    label.before(shell);
    shell.append(button, label);
    let open = !!search.value;
    const sync = () => {
      shell.dataset.open = String(open);
      shell.dataset.active = String(!!search.value);
      button.setAttribute("aria-expanded", String(open));
      button.setAttribute("aria-label", open ? "Replier la recherche" : search.value ? "Ouvrir la recherche, filtre actif" : "Rechercher une tâche");
      button.title = open ? "Replier la recherche" : search.value ? "Recherche active" : "Rechercher une tâche";
    };
    button.addEventListener("click", () => {
      open = !open;
      sync();
      if (open) {
        play(label, [{opacity: 0, transform: "scaleX(.92)"}, {opacity: 1, transform: "none"}]);
        search.focus();
      } else button.focus();
    });
    search.addEventListener("input", sync);
    search.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        event.preventDefault();
        open = false;
        sync();
        button.focus();
      }
    });
    document.addEventListener("click", event => {
      if (event.target.closest("#ccTaskResetFilters")) requestAnimationFrame(sync);
    });
    sync();
  }
})();
