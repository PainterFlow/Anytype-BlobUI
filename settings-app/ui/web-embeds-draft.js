export function createWebEmbedsDraft() {
  let api, baseline = null, pending = null;
  let resolveReady;
  // React pages mount before the application finishes wiring controllers, so
  // reads wait for init instead of failing on a half-initialized controller.
  const ready = new Promise(resolve => { resolveReady = resolve; });
  let snapshot = {
    loaded: false,
    locked: true,
    apiAvailable: false,
    providers: [],
  };
  const listeners = new Set();
  const values = () => ({
    providers: snapshot.providers.map(provider => ({
      id: provider.id,
      enabled: provider.enabled === true,
      options: { ...(provider.options || {}) },
    })),
  });
  const publish = patch => { snapshot = { ...snapshot, ...patch }; listeners.forEach(listener => listener()); };
  const dirty = () => baseline !== null && JSON.stringify(values()) !== JSON.stringify(baseline);
  const commitValues = next => {
    baseline = { providers: next.providers.map(provider => ({ ...provider, options: { ...(provider.options || {}) } })) };
    publish({ providers: next.providers.map(provider => ({ ...provider, options: { ...(provider.options || {}) } })) });
    api?.onChange();
  };
  const readSettings = integration => ({
    providers: (Array.isArray(integration?.providers) ? integration.providers : [])
      .filter(provider => typeof provider?.id === "string")
      .map(provider => ({
        id: provider.id,
        enabled: provider.enabled !== false,
        options: { ...(provider.options || {}) },
      })),
  });
  return {
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    getSnapshot: () => snapshot,
    init(options) { api = options; resolveReady(); },
    isDirty: dirty,
    commit(patch) { if (baseline) commitValues({ providers: (patch.providers || baseline.providers) }); },
    setLocked(locked) { if (snapshot.locked !== locked) publish({ locked }); },
    provider(id) { return snapshot.providers.find(provider => provider.id === id) || null; },
    changeProvider(id, patch) {
      if (!snapshot.loaded || snapshot.locked) return;
      publish({
        providers: snapshot.providers.map(provider => provider.id === id
          ? { ...provider, ...patch, options: { ...(provider.options || {}), ...(patch.options || {}) } }
          : provider),
      });
      api?.onChange();
    },
    discard() {
      if (!baseline) return;
      publish({ providers: baseline.providers.map(provider => ({ ...provider, options: { ...(provider.options || {}) } })) });
      api?.onChange();
    },
    async load() {
      if (pending) return pending;
      pending = (async () => {
        await ready;
        const integration = await api.invoke("web_embeds_status");
        const apiAvailable = integration?.apiAvailable === true;
        if (!baseline || !dirty()) {
          baseline = readSettings(integration);
          publish({ providers: baseline.providers.map(provider => ({ ...provider, options: { ...(provider.options || {}) } })), loaded: true, apiAvailable });
        } else publish({ apiAvailable });
        return integration;
      })();
      try { return await pending; } finally { pending = null; }
    },
    async save({ refresh = true } = {}) {
      if (!baseline) return;
      const next = values();
      if (!dirty()) return;
      const saved = await api.invoke("configure_web_embeds", { settings: { providers: next.providers } });
      commitValues(readSettings(saved));
      if (typeof saved.apiAvailable === "boolean") publish({ apiAvailable: saved.apiAvailable });
      // Enabling a provider or the hover layout needs metadata the cache may
      // not have yet; refresh in the background so embeds appear without a
      // manual reload. Failures surface through the Web Embeds log.
      if (refresh) {
        const request = api.refreshWebEmbeds ? api.refreshWebEmbeds() : api.invoke("refresh_web_embeds");
        request.catch(error => api.onRefreshError?.(error));
      }
    },
  };
}
