const severity = { info: 0, warning: 1, error: 2 };

export function isConnectionFailure(message) {
  const text = String(message).toLowerCase();
  return /anytype(?:'s)? local api/.test(text)
    && /(could not reach|timed out|timeout|unavailable)/.test(text);
}

function normalizeLevel(message, kind) {
  if (isConnectionFailure(message)) return "warning";
  return kind === "error" || kind === "warning" ? kind : "info";
}

export function createLogStore({ onEntry, now = Date.now } = {}) {
  const entries = [];
  const recent = new Map();
  let reportedErrors = new WeakMap();

  function add(message, kind, occurrence, time = new Date().toLocaleTimeString()) {
    const text = String(message);
    const level = normalizeLevel(text, kind);
    const hasOccurrence = occurrence !== null
      && (typeof occurrence === "object" || typeof occurrence === "function");
    const previous = hasOccurrence ? reportedErrors.get(occurrence) : null;
    if (previous) {
      if (severity[level] > severity[previous.level]) {
        previous.level = level;
        onEntry?.(previous);
        return true;
      }
      return false;
    }
    // Multiple metadata requests can fail together with different context prefixes.
    if (isConnectionFailure(text)) {
      const key = level + ":" + (isConnectionFailure(text)
        ? text.replace(/^.*?(?=could not reach|the request to anytype)/i, "") : text);
      const timestamp = now();
      for (const [message, at] of recent) {
        if (timestamp - at >= 5000) recent.delete(message);
      }
      if (recent.has(key)) return false;
      recent.set(key, timestamp);
    }
    const entry = { message: text, level, time };
    entries.push(entry);
    onEntry?.(entry);
    if (hasOccurrence) reportedErrors.set(occurrence, entry);
    return true;
  }

  function getSeverity() {
    if (entries.some(entry => entry.level === "error")) return "error";
    if (entries.some(entry => entry.level === "warning")) return "warning";
    return "info";
  }

  return Object.freeze({
    add,
    clear() { entries.length = 0; recent.clear(); reportedErrors = new WeakMap(); },
    entries() { return entries.slice(); },
    severity: getSeverity,
  });
}
