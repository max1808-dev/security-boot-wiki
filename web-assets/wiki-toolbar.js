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
  switcher.title = "切换 Wiki";
  switcher.setAttribute("aria-label", switcher.title);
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
})();
