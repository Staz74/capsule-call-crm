(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.ccTime = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
  const DATE_TIME_LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

  function browserTimeZone() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; }
    catch { return "UTC"; }
  }

  function validTimeZone(value) {
    const zone = String(value || "").trim();
    if (!zone) return "";
    try { new Intl.DateTimeFormat("en", { timeZone: zone }); return zone; }
    catch { return ""; }
  }

  function dateOnly(value) {
    const text = String(value || "").slice(0, 10);
    if (!DATE_ONLY.test(text)) return "";
    const date = new Date(text + "T12:00:00.000Z");
    return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text ? "" : text;
  }

  function formatDateOnly(value, locale = "fr-FR") {
    const day = dateOnly(value);
    if (!day) return "—";
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" })
      .format(new Date(day + "T12:00:00.000Z"));
  }

  function formatInstant(value, options = {}, locale = "fr-FR", timeZone) {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    const zone = timeZone || browserTimeZone();
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: zone }).format(date);
  }

  function localDateTimeInput(value, timeZone = browserTimeZone()) {
    if (!value) return "";
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(date).map(part => [part.type, part.value]));
    return p.year && p.month && p.day && p.hour && p.minute
      ? `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`
      : "";
  }

  function localDateTimeToInstant(value, timeZone = browserTimeZone()) {
    const input = String(value || "");
    if (!DATE_TIME_LOCAL.test(input) || !validTimeZone(timeZone)) return null;
    // Native datetime-local parsing uses the browser's local zone. Refuse silent
    // normalization of DST gaps instead of scheduling at a different wall time.
    const date = new Date(input);
    if (Number.isNaN(date.getTime()) || localDateTimeInput(date, timeZone) !== input) return null;
    return date;
  }

  function dateInZone(now = new Date(), timeZone = "UTC") {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: validTimeZone(timeZone) || "UTC",
      year: "numeric", month: "2-digit", day: "2-digit",
    }).format(now);
  }

  function calendarDayAge(publishedOn, now = new Date(), timeZone = "UTC") {
    const published = dateOnly(publishedOn);
    const today = dateInZone(now, timeZone);
    if (!published || today < published) return null;
    const toUtc = value => {
      const [year, month, day] = value.split("-").map(Number);
      return Date.UTC(year, month - 1, day);
    };
    return Math.floor((toUtc(today) - toUtc(published)) / 86400000);
  }

  return { browserTimeZone, validTimeZone, dateOnly, formatDateOnly, formatInstant,
    localDateTimeInput, localDateTimeToInstant, dateInZone, calendarDayAge };
});

