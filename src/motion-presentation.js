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
    if (!details.matches?.(".synthesis-picker") || !details.open) return;
    const menu = details.querySelector(".synthesis-picker-menu");
    if (menu) {
      menu.style.transformOrigin = "top left";
      play(menu, [{opacity: 0, transform: "translateY(-7px) scale(.94)"}, {opacity: 1, transform: "none"}]);
    }
  }, true);
  const wired = new WeakSet();
  document.addEventListener("pointerover", event => {
    if (event.pointerType !== "mouse" || !fine.matches || reduced.matches) return;
    const cta = event.target.closest("[data-q-create]");
    if (cta && !wired.has(cta)) {
      wired.add(cta);
      cta.classList.add("cc-motion-magnet");
      cta.addEventListener("pointermove", ev => {
        if (ev.pointerType !== "mouse" || reduced.matches) return;
        const rect = cta.getBoundingClientRect();
        cta.style.setProperty("--cc-mx", ((ev.clientX - rect.left - rect.width / 2) * .12) + "px");
        cta.style.setProperty("--cc-my", ((ev.clientY - rect.top - rect.height / 2) * .12) + "px");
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
})();
