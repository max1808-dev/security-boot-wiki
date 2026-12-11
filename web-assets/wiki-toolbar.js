(() => {
  const sites = [
    { name: "Security Boot Wiki", url: "https://max1808-dev.github.io/security-boot-wiki/" },
    { name: "NPU Wiki", url: "https://max1808-dev.github.io/npu-wiki/" },
  ];
  const headerTitle = document.querySelector(".md-header .md-header__title");
  if (!headerTitle || headerTitle.previousElementSibling?.matches(".wiki-switcher")) return;

  const pageURL = document.querySelector('link[rel="canonical"]')?.href ?? window.location.href;
  const current = sites.find(site => pageURL.startsWith(site.url));
  if (!current) return;

  const switcher = document.createElement("select");
  switcher.className = "wiki-switcher";
  switcher.setAttribute("aria-label", "切换 Wiki");
  for (const site of sites) {
    const selected = site === current;
    switcher.add(new Option(site.name, site.url, selected, selected));
  }

  switcher.addEventListener("change", () => {
    const destination = switcher.value;
    switcher.value = current.url;
    window.location.assign(destination);
  });
  headerTitle.before(switcher);

  const header = headerTitle.closest(".md-header");
  for (const control of header.querySelectorAll('.md-search [title], [for="__search"][title]')) {
    control.removeAttribute("title");
  }
  const tooltip = document.createElement("div");
  tooltip.className = "wiki-toolbar-tooltip";
  tooltip.hidden = true;
  tooltip.setAttribute("aria-hidden", "true");
  document.body.append(tooltip);

  const controls = ".wiki-toolbar-icon, .wiki-sidebar-controls button, .md-header__button[title]:not([for='__search']), .md-source";
  let active;

  function show(control) {
    const text = control.getAttribute("aria-label") || control.title || control.dataset.wikiTooltip;
    if (!text) return;

    active = control;
    control.dataset.wikiTooltip = text;
    if (control.hasAttribute("title")) {
      if (!control.hasAttribute("aria-label")) control.setAttribute("aria-label", text);
      control.removeAttribute("title");
    }
    tooltip.textContent = text;
    tooltip.hidden = false;

    const anchor = control.getBoundingClientRect();
    const width = tooltip.offsetWidth;
    const center = anchor.left + anchor.width / 2;
    const right = document.documentElement.clientWidth - width - 8;
    tooltip.style.left = `${Math.max(8, Math.min(center - width / 2, right))}px`;
    tooltip.style.top = `${anchor.bottom + 6}px`;
  }

  function hide() {
    active = undefined;
    tooltip.hidden = true;
  }

  header.addEventListener("pointerover", event => {
    const control = event.target.closest(`${controls}, [data-wiki-tooltip]`);
    if (control && event.pointerType !== "touch") show(control);
  });
  header.addEventListener("focusin", event => {
    const control = event.target.closest(`${controls}, [data-wiki-tooltip]`);
    if (control?.matches(":focus-visible")) show(control);
  });
  for (const eventName of ["pointerout", "focusout"]) {
    header.addEventListener(eventName, event => {
      if (active?.contains(event.target) && !active.contains(event.relatedTarget)) hide();
    });
  }
  header.addEventListener("click", hide);
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") hide();
  });
  window.addEventListener("resize", hide);
})();
