(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.ccRecruitmentModel = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const METRICS = {
    preselected: "preselected",
    retained: "retained",
    refused: "refused",
  };

  function sumMetric(rows, campaignId, metricKey) {
    return (rows || []).reduce((sum, row) =>
      String(row.campaign_id || "") === String(campaignId || "")
        && row.metric_key === metricKey ? sum + Number(row.value || 0) : sum, 0);
  }

  function campaignStats(campaign, metrics, interviews) {
    const id = campaign?.id;
    const own = (interviews || []).filter(row => String(row.campaign_id || "") === String(id || ""));
    return {
      applications: Math.max(0, Number(campaign?.applications_received_total || 0)),
      preselected: sumMetric(metrics, id, METRICS.preselected),
      scheduled: sumMetric(metrics, id, "interviews_scheduled"),
      completed: sumMetric(metrics, id, "interviews_done"),
      noShow: sumMetric(metrics, id, "interviews_no_show"),
      retained: sumMetric(metrics, id, METRICS.retained),
      refused: sumMetric(metrics, id, METRICS.refused),
    };
  }

  function cumulativeDelta(previous, next) {
    const before = Number(previous), after = Number(next);
    if (!Number.isSafeInteger(before) || before < 0 || !Number.isSafeInteger(after) || after < 0) {
      throw new RangeError("Le total doit être un entier positif ou nul.");
    }
    return after - before;
  }

  function announcementAgeWarning(campaign, now, timeApi) {
    if (!campaign || campaign.status !== "active" || !campaign.published_on) return false;
    const age = timeApi.calendarDayAge(campaign.published_on, now,
      campaign.published_timezone || "UTC");
    return age !== null && age >= 7;
  }

  function sortAnnouncements(rows) {
    return [...(rows || [])].sort((a, b) => {
      const active = Number(b.status === "active") - Number(a.status === "active");
      return active || String(b.published_on || b.created_at || "")
        .localeCompare(String(a.published_on || a.created_at || ""));
    });
  }

  return { campaignStats, cumulativeDelta, announcementAgeWarning, sortAnnouncements };
});

