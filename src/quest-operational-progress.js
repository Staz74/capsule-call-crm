(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.ccQuestOperationalProgress = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const missing = {
    "phase4:main:assiduite": { value: "Source disponible, mesure non consolidée", detail: "Absences déclarées, retards et premières connexions existent dans les fiches et les KPI. Le périmètre exact des cas injustifiés et leur agrégation restent à définir." },
    "phase4:main:transversaux": { value: "Source complète indisponible", detail: "L’import rendez-vous actuel est limité au LPP. L’objectif porte sur les rendez-vous transversaux, tous produits, par conseiller." },
    "phase4:main:acquisition": { value: "Critère à préciser", detail: "Les candidatures et leurs statuts sont disponibles. La définition d’un candidat qualifié et la cible restent à préciser." },
    "phase4:main:recrutement": { value: "Résultat de cohorte indisponible", detail: "Les évaluations et le transfert vers l’onboarding existent. La cohorte, le délai et le résultat attendu par métier ne sont pas définis." }
  };
  function percent(value) { return Number(value).toLocaleString("fr-FR", { maximumFractionDigits: 1 }) + " %"; }
  function rate(metric, target, period, targetLabel) {
    if (!metric || metric.complete !== true || metric.value == null || metric.value === "" || !Number.isFinite(Number(metric.value))) return { status: "unavailable", value: "Indisponible", detail: (metric && metric.reason) || "La source ne permet pas un résultat complet et fiable." };
    const measured = Number(metric.value), numericTarget = target && target.target_value != null && Number.isFinite(Number(target.target_value)) ? Number(target.target_value) : null;
    const targetValue = numericTarget != null ? percent(numericTarget) + " visé" : (target && target.target_note) || targetLabel || "Référence, cible chiffrée non définie";
    return {
      status: "available", value: percent(measured) + " · " + targetValue,
      metricValue: measured, targetValue: numericTarget, unit: "%",
      progressPct: numericTarget != null && numericTarget > 0 ? Math.max(0, Math.min(100, measured / numericTarget * 100)) : null,
      gapPp: numericTarget != null ? numericTarget - measured : null,
      detail: "Rendez-vous Brokerlink · " + (period || "période non disponible")
    };
  }
  function validationRate(rows) {
    if (!Array.isArray(rows) || !rows.length) return null;
    const count = value => Number.isSafeInteger(value) && value >= 0;
    let validated=0,refused=0,answered=0,busy=0,contextComplete=true;
    for (const row of rows) {
      if (!row || row.complete!==true || !count(row.validated) || !count(row.refused)) return null;
      validated+=row.validated;refused+=row.refused;
      if (count(row.answered) && count(row.busy)) {answered+=row.answered;busy+=row.busy;}
      else contextComplete=false;
    }
    const denominator=validated+refused;
    if (!denominator || !Number.isSafeInteger(denominator)) return null;
    return {value:100*validated/denominator,validated,refused,
      answered:contextComplete?answered:null,busy:contextComplete?busy:null};
  }
  function forQuest(stableKey, sources) {
    const data = sources || {};
    if (stableKey === "quest:main:appointment-validation-rate") {
      const counts=validationRate(data.validationCounts);
      if (!counts) return {status:"unavailable",value:"Non disponible",detail:"Répondus, validés, refusés et occupés : non disponibles. Compteurs à raccorder ou dénominateur nul. Cible à configurer."};
      const display=n=>n==null?"Non disponible":n.toLocaleString("fr-FR");
      return {status:"available",value:percent(counts.value),metricValue:counts.value,unit:"%",
        targetValue:null,progressPct:null,detail:"Répondus : "+display(counts.answered)+" · Validés : "+display(counts.validated)+" · Refusés : "+display(counts.refused)+" · Occupés : "+display(counts.busy)+" · Occupés exclus du calcul. Cible à configurer."};
    }
    if (stableKey === "phase4:main:presence") {
      if (data.loading) return { status: "loading", value: "Chargement…", detail: "KPI de rendez-vous · période en cours" };
      if (data.error) return { status: "unavailable", value: "Indisponible", detail: data.error };
      return rate(data.rates && data.rates.presence, data.targets && data.targets.presence, data.period, "Cible non définie");
    }
    if (stableKey === "phase4:main:transformation") {
      if (data.loading) return { status: "loading", value: "Chargement…", detail: "Signatures / rendez-vous honorés · période en cours" };
      if (data.error) return { status: "unavailable", value: "Indisponible", detail: data.error };
      return rate(data.rates && data.rates.transformation, data.targets && data.targets.transformation, data.period, "Référence à préciser");
    }
    if (stableKey === "phase4:main:stabilite-equipes") {
      const snapshot = data.stability;
      const target = data.targets && data.targets.master;
      const targetValue = target && target.target_value != null ? Number(target.target_value) : null;
      if (!snapshot) return { status: "unavailable", value: "Indisponible", detail: "La source équipe du tableau de bord n’est pas chargée." };
      if (snapshot.masterComplete && Number.isFinite(Number(snapshot.masterCount)) && Number.isFinite(targetValue)) {
        const measured = Number(snapshot.masterCount);
        return { status: "partial", value: "Téléprospecteurs MASTER + CHALLENGER : " + snapshot.masterCount + " / " + targetValue + " · " + (snapshot.masterPeriod || "dernier mois clôturé"), metricValue: measured, targetValue, unit: "personnes", progressPct: targetValue > 0 ? Math.max(0, Math.min(100, measured / targetValue * 100)) : null, remaining: Math.max(0, targetValue - measured), detail: "Conseillers capables de 40 ouvertures : indisponible · mesure individuelle non fiable" };
      }
      return { status: "unavailable", value: "Résultat partiel indisponible", detail: "Téléprospecteurs MASTER + CHALLENGER : rattachements ou KPI incomplets. Conseillers capables de 40 ouvertures : mesure individuelle non fiable." };
    }
    if (Object.prototype.hasOwnProperty.call(missing, stableKey)) {
      const item = missing[stableKey];
      return { status: "unavailable", value: item.value, detail: item.detail };
    }
    return { status: "unavailable", value: "Aucune source opérationnelle reliée", detail: "Aucune règle de calcul fiable n’est raccordée à cet objectif." };
  }
  function createLoader(options) {
    const config = options || {};
    const ttlMs = Number(config.ttlMs) > 0 ? Number(config.ttlMs) : 60000;
    const now = typeof config.now === "function" ? config.now : Date.now;
    const cache = new Map(), pending = new Map(), generations = new Map();
    return {
      load(key, fetcher) {
        const cacheKey = String(key), cached = cache.get(cacheKey);
        if (cached && now() < cached.expiresAt) return Promise.resolve(cached.value);
        const generation = generations.get(cacheKey) || 0;
        const existing = pending.get(cacheKey);
        if (existing && existing.generation === generation) return existing.promise;
        const request = Promise.resolve().then(fetcher).then(value => {
          if ((generations.get(cacheKey) || 0) === generation) cache.set(cacheKey, { value, expiresAt: now() + ttlMs });
          return value;
        }).finally(() => { if (pending.get(cacheKey)?.promise === request) pending.delete(cacheKey); });
        pending.set(cacheKey, { generation, promise: request });
        return request;
      },
      invalidate(key) {
        if (key == null) {
          for (const keyValue of new Set([...cache.keys(), ...pending.keys()])) generations.set(keyValue, (generations.get(keyValue) || 0) + 1);
          cache.clear();
          return;
        }
        const cacheKey = String(key);
        generations.set(cacheKey, (generations.get(cacheKey) || 0) + 1);
        cache.delete(cacheKey);
      }
    };
  }
  return { forQuest, createLoader, validationRate };
});
