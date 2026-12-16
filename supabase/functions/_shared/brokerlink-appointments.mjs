// Brokerlink 1.2 normalization. Only documented fields are retained. Client names
// and arbitrary free text never enter the CRM appointment projection.
export const BROKERLINK_STATUSES = Object.freeze({
  effectue_signe: "Signé", effectue_non_signe: "Non signé",
  effectue_delai: "En réflexion", non_argumente: "Non argumenté",
  lapin: "Lapin", deplace: "Reporté", pending: "En attente", annule: "Annulé"
});
const codes = {
  contact: ["oui", "non"], argumentation: ["oui", "non"],
  argumentation_non_raison: ["indisponible", "refus", "autre"],
  resultat: ["signe", "non_signe"], raison_non_signe: ["impossible", "refus", "delai"],
  motif: ["prix", "deja_couvert", "pas_interesse", "hors_cible", "refuse_ecouter", "pas_le_temps", "reflexion", "autre"],
  impossible_precision: ["engaged", "ai", "sick", "poursuite", "leaving"],
  deplace_par: ["client", "conseiller"], source: ["interne", "partenaire"]
};
export function validDate(value) {
  const s = String(value ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + "T00:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : null;
}
function code(value, allowed) {
  const raw = typeof value === "object" && value ? value.value : value;
  const s = String(raw ?? "").trim().toLowerCase();
  return allowed.includes(s) ? s : null;
}
function time(value) {
  const s = String(value ?? "").trim();
  return /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(s) ? s : null;
}
function timestamp(value) {
  if (typeof value !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}
export function normalizeAppointment(raw, employeeIdByEmail) {
  if (!raw || typeof raw !== "object") throw new Error("Rendez-vous invalide.");
  const id = String(raw.id ?? "").trim();
  const appointmentDate = validDate(raw.date_rdv);
  const bookedDate = validDate(raw.pris_le);
  if (!id || id.length > 120 || !appointmentDate || !bookedDate) {
    throw new Error("Identifiant ou date de rendez-vous invalide.");
  }
  const f = raw.feedback && typeof raw.feedback === "object" && !Array.isArray(raw.feedback) ? raw.feedback : null;
  const details = f ? Object.fromEntries(Object.entries(codes).map(([key, allowed]) => [key, code(f[key], allowed)])) : null;
  if (details) {
    for (const key of ["deplace_date", "delai_date"]) details[key] = validDate(f[key]);
    for (const key of ["deplace_heure", "delai_heure"]) details[key] = time(f[key]);
    const stamp = typeof f.submitted_at === "string" && /(?:Z|[+-]\d{2}:\d{2})$/.test(f.submitted_at) ? Date.parse(f.submitted_at) : NaN;
    details.submitted_at = Number.isFinite(stamp) ? new Date(stamp).toISOString() : null;
  }
  const employeeId = email => employeeIdByEmail.get(String(email ?? "").trim().toLowerCase()) || null;
  const status = String(raw.statut?.value ?? "").trim().toLowerCase();
  const campaign = typeof raw.campagne === "string" ? raw.campagne.trim().slice(0, 160) || null : null;
  const type = ["physique", "visio"].includes(raw.type) ? raw.type : null;
  return {
    brokerlink_appointment_id: id,
    campaign: campaign?.toUpperCase() === "LPP" ? "LPP" : campaign,
    appointment_type: type,
    caller_employee_id: employeeId(raw.email),
    counselor_employee_id: employeeId(raw.conseiller_email),
    counselor_name: typeof raw.conseiller === "string" ? raw.conseiller.trim().slice(0, 160) || null : null,
    booked_date: bookedDate, booked_at: timestamp(raw.pris_le), appointment_date: appointmentDate,
    appointment_time: time(raw.heure),
    status_value: Object.hasOwn(BROKERLINK_STATUSES, status) ? status : null,
    status_label: BROKERLINK_STATUSES[status] || null,
    feedback_contact: details?.contact ?? null,
    feedback_argumentation: details?.argumentation ?? null,
    feedback_argumentation_reason: details?.argumentation_non_raison ?? null,
    feedback_result: details?.resultat ?? null,
    feedback_non_signature_reason: details?.raison_non_signe ?? null,
    feedback_submitted_at: details?.submitted_at ?? null,
    feedback_received: !!f, feedback_details: details,
  };
}

// Both date views can contain the same stable appointment. Never delete rows
// absent from a window. Reject incomplete pages before any database writes.
export async function collectAppointments({from,to,employeeIdByEmail,fetchPage,pause}) {
  const collected=new Map(); let sourceRows=0;
  for(const dateType of ['rdv','prise']) {
    const seen=new Set(); let lastPage=0,expectedTotal=-1,received=0;
    for(let page=1;page<=Math.max(1,lastPage);page++) {
      const result=await fetchPage(dateType,page);
      if(!Array.isArray(result?.data)||Number(result?.meta?.page)!==page)throw new Error('Pagination appointments invalide.');
      const last=Number(result.meta.last_page),total=Number(result.meta.total);
      if(!Number.isSafeInteger(last)||last<1||last>100||!Number.isSafeInteger(total)||total<0)
        throw new Error('Métadonnées appointments invalides.');
      if(!lastPage){lastPage=last;expectedTotal=total;}
      else if(last!==lastPage||total!==expectedTotal)throw new Error('Pagination appointments modifiée pendant la lecture.');
      received+=result.data.length;
      for(const raw of result.data){
        const row=normalizeAppointment(raw,employeeIdByEmail);
        const reference=dateType==='rdv'?row.appointment_date:row.booked_date,id=row.brokerlink_appointment_id;
        if(reference<from||reference>to||seen.has(id))throw new Error('Rendez-vous dupliqué ou hors période Brokerlink.');
        seen.add(id);collected.set(id,row);
      }
      if(page<lastPage)await pause(1500);
    }
    if(received!==expectedTotal)throw new Error('Réponse appointments incomplète.');
    sourceRows+=received;await pause(1500);
  }
  return {collected,sourceRows};
}
