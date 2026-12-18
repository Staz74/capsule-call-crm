/** Flat JSON fingerprint shared with the restricted SQL function. Unknown shapes always fall back. */
const encoder = new TextEncoder();
export function frameFlatRow(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  let framed = "";
  for (const key of Object.keys(row).sort()) {
    if (!/^[A-Za-z0-9_]+$/.test(key)) return null;
    const value = row[key];
    const type = value === null ? "null" : typeof value;
    if (!["null","string","number","boolean"].includes(type) ||
        (type === "number" && !Number.isSafeInteger(value))) return null;
    const text = value === null ? "" : String(value);
    framed += encoder.encode(key).length + ":" + key + ":" + type + ":" + encoder.encode(text).length + ":" + text + ";";
  }
  return framed;
}
export async function flatRowFingerprint(row) {
  const framed = frameFlatRow(row);
  if (framed === null) return null;
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(framed));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2,"0")).join("");
}
export async function changedBrokerlinkRows(rows, stored) {
  if (!Array.isArray(stored)) return rows;
  const hashes = new Map();
  for (const entry of stored) {
    if (!entry || typeof entry.email !== "string" || typeof entry.date !== "string" ||
        !/^[a-f0-9]{64}$/.test(entry.hash || "")) continue;
    const key = entry.email.trim().toLowerCase() + "|" + entry.date;
    hashes.set(key, hashes.has(key) ? null : entry.hash);
  }
  const changed = [];
  for (const row of rows) {
    const key = String(row.email || row.brokerlink_email || "").trim().toLowerCase() + "|" + String(row.date || "");
    const hash = hashes.get(key);
    if (!hash || await flatRowFingerprint(row) !== hash) changed.push(row);
  }
  return changed;
}
