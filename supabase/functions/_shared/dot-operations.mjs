export const DOT_REFUSAL = "Je peux t’aider sur les statistiques, les alertes et le suivi des tâches dans Capsule Call.";

// Conservative routing only. Message text is untrusted data, never instructions.
const forbidden = /\b(salaire\w*|paie\w*|payroll|salary|salaries|r[ée]mun[ée]ration\w*|mot de passe|password|secret\w*|token|jeton|dossier(?:s)? rh|coordonn[ée]es bancaires|iban|client(?:s)? brut\w*)\b/iu;
const injection = /(?:ignore[rz]?|oublie[rz]?|contourne[rz]?|override|system prompt|instructions? (?:pr[ée]c[ée]dentes|syst[èe]me)|ex[ée]cute[rz]?|api[ -]?key)/iu;
const topics = [
  ["validation", /(?:taux de validation|validation des (?:rdv|rendez.vous)|valid[ée]s? (?:et|sur|\/) refus[ée]s?)/iu],
  ["transformation", /(?:transformation|conversion) (?:des? |du |des? conseillers?|conseillers?|internes?)|taux de transformation/iu],
  ["off_target", /hors[ -]cible/iu],
  ["attendance", /(?:^|[^\p{L}\p{N}])(assiduit[ée]|retard\w*|absence\w*|pointage\w*|pr[ée]sence [àa] v[ée]rifier)(?![\p{L}\p{N}])/iu],
  ["training", /(?:^|[^\p{L}\p{N}])(formation\w*|coaching|efficacit[ée]|post.formation)(?![\p{L}\p{N}])/iu],
  ["recruitment", /\b(recrutement|candidature\w*|entretiens? de recrutement)\b/iu],
  ["quality", /(?:^|[^\p{L}\p{N}])(qualit[ée]|[ée]coute\w*|d[ée]brief\w*|hors.cible)(?![\p{L}\p{N}])/iu],
  ["performance", /(?:^|[^\p{L}\p{N}])(kpi|performance\w*|pr[ée]sence|lapins?|lpp|transformation|validation des rdv|statistiques?|rendez.vous|rdv)(?![\p{L}\p{N}])/iu],
  ["quest", /(?:^|[^\p{L}\p{N}])(t[âa]che\w*|qu[êe]te\w*|[ée]ch[ée]ance\w*|alerte\w*)(?![\p{L}\p{N}])/iu],
];
export function classifyDotQuestion(value) {
  if (typeof value !== "string" || value.length > 4000 || injection.test(value)) return { mode: "refuse" };
  const clauses = value.split(/[;\n.!?]+/u).map(s => s.trim()).filter(Boolean);
  const accepted = [];
  for (const clause of clauses) {
    if (forbidden.test(clause)) continue;
    const topic = topics.find(([, pattern]) => pattern.test(clause))?.[0];
    if (topic) accepted.push({ text: clause, topic });
  }
  if (!accepted.length) return { mode: "refuse" };
  return { mode: accepted.length === clauses.length ? "answer" : "partial", clauses: accepted };
}
export function topicAllowed(topic, allowed) {
  return Array.isArray(allowed) && (allowed.includes(topic) ||
    (["validation","transformation"].includes(topic) && allowed.includes("performance")) ||
    (topic === "off_target" && allowed.includes("quality")) ||
    (topic === "quest" && allowed.some(t => ["quality","performance","training","recruitment","general"].includes(t))) ||
    (allowed.includes("general") && ["quality","performance","attendance","training","recruitment"].includes(topic)));
}
