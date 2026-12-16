// What the hoverbar says: toasts and tooltips. One of each, shared.

// show(text, { action: {label, run} }). A new toast replaces the one showing.
function createToasts(layer) {
  const INFO_MS = 4000;
  const ACTION_MS = 7000;
  const toast = element("div", "toast");
  const text = element("span", "text", "", { role: "status" });
  const action = element("button", "", "", { type: "button" });
  toast.append(text, action);
  layer.appendChild(toast);

  let timer = null;
  let left = 0; // time still to show
  let since = 0; // when the timer last started
  let run = null;

  function hide() {
    clearTimeout(timer);
    timer = null;
    toast.classList.remove("show");
  }
  function start() {
    clearTimeout(timer);
    since = Date.now();
    timer = setTimeout(hide, left);
  }
  // Nobody should lose a message while reading it or reaching for its button.
  function pause() {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
    left = Math.max(1000, left - (Date.now() - since));
  }
  function resume() {
    if (timer === null && toast.classList.contains("show")) start();
  }
  toast.addEventListener("mouseenter", pause);
  toast.addEventListener("mouseleave", resume);
  toast.addEventListener("focusin", pause);
  toast.addEventListener("focusout", resume);
  toast.addEventListener("mousedown", (e) => e.preventDefault()); // the page keeps its focus
  toast.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hide();
  });
  action.addEventListener("click", () => {
    hide();
    if (run) run();
  });

  return {
    show(message, { action: next } = {}) {
      run = next ? next.run : null;
      text.textContent = message;
      action.textContent = next ? next.label : "";
      action.classList.toggle("hidden", !next);
      toast.classList.add("show");
      left = next ? ACTION_MS : INFO_MS;
      start();
    },
    hide,
  };
}

// Elements name their tooltip with data-tip and, where one exists, data-keys.
// Moving from one control to the next shows the next tooltip at once.
function createTooltips({ root, layer, blocked }) {
  const DELAY_MS = 500;
  const WARM_MS = 300;
  const tip = element("div", "tip", "", { "aria-hidden": "true" }); // controls carry their own names
  layer.appendChild(tip);
  let timer = null;
  let owner = null;
  let hiddenAt = 0;

  function show() {
    if (!owner.isConnected || blocked()) return;
    tip.textContent = owner.dataset.tip;
    if (owner.dataset.keys) tip.appendChild(element("span", "key", owner.dataset.keys));
    const at = owner.getBoundingClientRect();
    tip.style.left = "0px"; // measure at full width
    const room = window.innerWidth - tip.offsetWidth - 8;
    tip.style.left = Math.round(Math.max(8, Math.min(at.left + at.width / 2 - tip.offsetWidth / 2, room))) + "px";
    tip.style.top = Math.round(at.bottom + 7) + "px";
    tip.classList.add("show");
  }
  function hide() {
    clearTimeout(timer);
    if (tip.classList.contains("show")) hiddenAt = Date.now();
    tip.classList.remove("show");
    owner = null;
  }
  function want(target) {
    const next = target.closest ? target.closest("[data-tip]") : null;
    if (next === owner) return;
    const warm = tip.classList.contains("show") || Date.now() - hiddenAt < WARM_MS;
    hide();
    owner = next;
    if (next) timer = setTimeout(show, warm ? 0 : DELAY_MS);
  }
  root.addEventListener("mouseover", (e) => want(e.target));
  root.addEventListener("mouseout", (e) => {
    if (!e.relatedTarget) hide(); // left the bar
  });
  root.addEventListener("focusin", (e) => {
    if (e.target.matches(":focus-visible")) want(e.target);
  });
  for (const type of ["focusout", "mousedown", "keydown"]) {
    root.addEventListener(type, () => {
      hide();
      hiddenAt = 0;
    });
  }
  return { hide };
}
