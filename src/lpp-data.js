(() => {
  const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;

  function isValidIsoDate(value) {
    const date = String(value ?? "");
    if (!isoDatePattern.test(date)) return false;
    const parsed = new Date(date + "T00:00:00.000Z");
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
  }

  function count(value) {
    if (value === null || value === undefined || value === "") return null;
    const parsed = typeof value === "number" ? value : Number(String(value).trim().replace(",", "."));
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }

  function openingValue(row) {
    if (!row || typeof row !== "object") return null;
    const brokerlink = String(row.source || "").toLowerCase() === "brokerlink-api";
    if (Object.prototype.hasOwnProperty.call(row, "ouvertures_lpp")) return count(row.ouvertures_lpp);
    if (brokerlink || Object.prototype.hasOwnProperty.call(row, "signatures_lca")) return null;
    return count(row.signatures_lpp ?? row.signatures_confirmees ?? row.signature_confirmee ??
      row.signatures_validees ?? row.ouvertures_confirmees ?? row.ouverture_confirmee);
  }

  // This is a local cache partition key, never an authorization boundary.
  function cacheScope({ userId = "", role = "", links = [] } = {}) {
    const normalizedLinks = [...new Set((Array.isArray(links) ? links : [])
      .map(value => String(value ?? "").trim().toLowerCase()).filter(Boolean))].sort();
    const source = [String(userId), String(role), ...normalizedLinks].join("\n");
    let first = 0x811c9dc5, second = 0x9e3779b9;
    for (let i = 0; i < source.length; i++) {
      const code = source.charCodeAt(i);
      first = Math.imul(first ^ code, 0x01000193);
      second = Math.imul(second ^ code, 0x85ebca6b);
    }
    return "v1:" + (first >>> 0).toString(16) + (second >>> 0).toString(16) + ":" + normalizedLinks.length;
  }

  window.ccLppData = Object.freeze({ isValidIsoDate, openingValue, cacheScope });
})();
