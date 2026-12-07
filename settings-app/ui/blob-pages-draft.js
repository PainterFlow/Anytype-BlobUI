export function createBlobPagesDraft() {
  let api, baseline = null, pending = null, spacesPending = null;
  let snapshot = {
    loaded: false,
    locked: true,
    enabled: false,
    bookmarkEnabled: false,
    bookmarkDirection: "anytypeToBrowser",
    bookmarkSpaceId: "",
    bookmarkSpaces: [],
    bookmarkSpacesLoaded: false,
    bookmarkSpacesError: "",
    bookmarkWriteAccess: false,
  };
  const listeners = new Set();
  const values = () => ({
    enabled: snapshot.enabled,
    bookmarkEnabled: snapshot.bookmarkEnabled,
    bookmarkDirection: snapshot.bookmarkDirection,
    bookmarkSpaceId: snapshot.bookmarkSpaceId,
  });
  const publish = patch => { snapshot = { ...snapshot, ...patch }; listeners.forEach(listener => listener()); };
  const dirty = () => baseline !== null && JSON.stringify(values()) !== JSON.stringify(baseline);
  const commitValues = next => { baseline = { ...next }; publish(next); api?.onChange(); };
  const readSettings = integration => ({
    enabled: integration.enabled === true,
    bookmarkEnabled: integration.bookmarks?.enabled === true,
    bookmarkDirection: typeof integration.bookmarks?.direction === "string" ? integration.bookmarks.direction : "anytypeToBrowser",
    bookmarkSpaceId: typeof integration.bookmarks?.spaceId === "string" ? integration.bookmarks.spaceId : "",
  });
  return {
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    getSnapshot: () => snapshot,
    init(options) { api = options; },
    isDirty: dirty,
    commit(patch) { if (baseline) commitValues({ ...baseline, ...patch }); },
    setLocked(locked) { if (snapshot.locked !== locked) publish({ locked }); },
    change(patch) { if (!snapshot.loaded || snapshot.locked) return; publish(patch); api?.onChange(); },
    discard() { if (baseline) { publish(baseline); api?.onChange(); } },
    async load() {
      if (pending) return pending;
      pending = (async () => {
        const integration = await api.invoke("blob_pages_status");
        if (!baseline || !dirty()) {
          baseline = readSettings(integration);
          publish({ ...baseline, loaded: true });
        }
        return integration;
      })();
      try { return await pending; } finally { pending = null; }
    },
    async loadSpaces() {
      if (!api?.invoke) return { spaces: [] };
      if (spacesPending) return spacesPending;
      spacesPending = (async () => {
        try {
          const result = await api.invoke("discover_blob_pages_bookmark_spaces");
          const spaces = Array.isArray(result?.spaces) ? result.spaces : [];
          const patch = {
            bookmarkSpaces: spaces,
            bookmarkSpacesLoaded: true,
            bookmarkSpacesError: "",
            bookmarkWriteAccess: result?.writeAccess === true,
          };
          const discoveredSpace = typeof result?.settings?.spaceId === "string" ? result.settings.spaceId : "";
          if (discoveredSpace && !snapshot.bookmarkSpaceId) {
            baseline = { ...baseline, bookmarkSpaceId: discoveredSpace };
            patch.bookmarkSpaceId = discoveredSpace;
          }
          publish(patch);
          return result;
        } catch (error) {
          publish({
            bookmarkSpaces: [],
            bookmarkSpacesLoaded: true,
            bookmarkSpacesError: String(error?.message || error),
            bookmarkWriteAccess: false,
          });
          return { spaces: [], errors: [{ error: String(error?.message || error) }] };
        }
      })();
      try { return await spacesPending; } finally { spacesPending = null; }
    },
    async save() {
      if (!baseline) return;
      const next = values();
      if (next.enabled !== baseline.enabled) {
        await api.invoke("configure_blob_pages", { enabled: next.enabled });
      }
      if (next.bookmarkEnabled !== baseline.bookmarkEnabled
        || next.bookmarkDirection !== baseline.bookmarkDirection
        || next.bookmarkSpaceId !== baseline.bookmarkSpaceId) {
        await api.invoke("configure_blob_pages_bookmarks", {
          settings: {
            enabled: next.bookmarkEnabled,
            direction: next.bookmarkDirection,
            spaceId: next.bookmarkSpaceId || null,
          },
        });
      }
      commitValues(next);
    },
  };
}
