(() => {
  const buttons = [...document.querySelectorAll("button[data-permission]")];
  async function refresh(error) {
    let grants;
    try { grants = (await browser.permissions.getAll()).data_collection; } catch { /* Older browsers cannot grant these permissions. */ }
    for (const button of buttons) {
      const category = button.dataset.permission;
      const supported = Array.isArray(grants);
      const allowed = supported && grants.includes(category);
      button.disabled = !supported;
      button.dataset.allowed = String(allowed);
      const label = category === "bookmarksInfo" ? "bookmark sharing" : "settings sharing";
      button.textContent = (allowed ? "Turn off " : "Allow ") + label;
      document.getElementById(category + "-status").textContent = error?.category === category
        ? error.message : !supported ? "This browser does not support Firefox data-sharing permissions."
          : allowed ? "Allowed" : "Not allowed";
    }
  }
  for (const button of buttons) {
    button.addEventListener("click", async () => {
      const category = button.dataset.permission;
      const permission = { data_collection: [category] };
      try {
        if (button.dataset.allowed === "true") await browser.permissions.remove(permission);
        else await browser.permissions.request(permission);
        await refresh();
      } catch {
        await refresh({ category, message: "Change this permission under Permissions and data in about:addons." });
      }
    });
  }
  browser.permissions.onAdded?.addListener(() => { void refresh(); });
  browser.permissions.onRemoved?.addListener(() => { void refresh(); });
  void refresh();
})();
