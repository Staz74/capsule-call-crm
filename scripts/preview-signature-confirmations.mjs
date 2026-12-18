/**
 * Simulation isolée du contrat de confirmation. Aucun accès réseau ou stockage.
 * La clé doit provenir d'une signature vérifiée et stable, jamais d'un RDV.
 */
const validDay = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value+"T00:00:00Z")) &&
  new Date(value+"T00:00:00Z").toISOString().slice(0,10)===value;
const key = value => typeof value === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
const fingerprint = c => JSON.stringify([c.kind,c.signatureKey,c.receivedOn,c.expectedVersion??null]);

export function applyConfirmation(ledger,command) {
  if (!command || !key(command.operationId) || !key(command.signatureKey) ||
      !validDay(command.receivedOn) || !["confirm","correct"].includes(command.kind))
    throw new Error("Confirmation ou date métier invalide.");
  const priorOperation=ledger.events.find(e=>e.operationId===command.operationId);
  if (priorOperation) {
    if (fingerprint(priorOperation)!==fingerprint(command)) throw new Error("Clé de reprise utilisée pour une autre opération.");
    return ledger;
  }
  const previous=ledger.records.find(r=>r.signatureKey===command.signatureKey);
  if (command.kind==="confirm" && previous) throw new Error("Signature déjà enregistrée.");
  if (command.kind==="correct" && (!previous || command.expectedVersion!==previous.version))
    throw new Error("Version de confirmation incompatible.");
  const record={signatureKey:command.signatureKey,receivedOn:command.receivedOn,version:(previous?.version||0)+1};
  const event={operationId:command.operationId,kind:command.kind,signatureKey:command.signatureKey,
    receivedOn:command.receivedOn,expectedVersion:command.expectedVersion??null};
  return {...ledger,records:[...ledger.records.filter(r=>r.signatureKey!==record.signatureKey),record],events:[...ledger.events,event]};
}

export function countConfirmations(ledger,from,to) {
  if (!validDay(from) || !validDay(to) || from>to) throw new Error("Période invalide.");
  if (!ledger.coverage?.complete || !validDay(ledger.coverage.from) || !validDay(ledger.coverage.to) ||
      ledger.coverage.from>from || ledger.coverage.to<to) return null;
  return ledger.records.filter(r=>r.receivedOn>=from && r.receivedOn<=to).length;
}
