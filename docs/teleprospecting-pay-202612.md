# Rémunération téléprospection · proposition de recette

Cette proposition est réservée aux périodes ouvertes. Les instantanés clôturés sont retournés tels quels. Elle ne modifie aucune fiche, aucun contrat existant, aucun historique ni les règles des autres métiers. Les écritures de preuves passent par les contrôles direction déjà utilisés par la gestion de paie. La migration proposée étend le journal existant et ses contraintes, sans modifier les permissions.

## Règles versionnées

- Décembre 2026 uniquement : statut actuel de l’actif, fixe de 650 000 Ar en intégration ou débutant, 800 000 Ar autonome. Le fixe de 1 000 000 Ar exige une validation de direction datée et référencée du bilan des deux premiers mois. Une seule attribution est possible en décembre. Le prorata va de la date de début réelle à la fin du mois, sur les jours calendaires du mois. Les sortants restent à examiner séparément.
- Décembre ne déduit aucun malus de production, qualité ou retard. Les absences non rémunérées et les régularisations sont à vérifier séparément. Aucun montant d’absence n’est inventé. Une anomalie laisse le montant payable incomplet.
- À partir de janvier 2027 : fixe proratisé par dates de statut validées, avec 1 000 000 Ar acquis après validation explicite, jamais déduit de l’ancienneté seule. La proposition retient deux mois calendaires depuis le début réel, avec bilan couvrant cette période. Cette convention et le prorata calendaire sont à confirmer avant toute mise en production.
- Trois rendez-vous valides par journée travaillée. Le dépassement vaut 10 000 Ar par rendez-vous. Le manque vaut 20 000 Ar par rendez-vous uniquement pendant l’autonomie et après validation du nombre examiné. Un refus qualité identifié exclut le rendez-vous une seule fois, sans deuxième retenue. Les retards validés valent 10 000, 20 000 ou 30 000 Ar selon les durées existantes de 1–10, 11–30 et plus de 30 minutes.
- Signatures confirmées et datées d’acquisition, dédupliquées par référence stable. Les tranches progressives sont de 25 000 Ar pour 1–5, 50 000 pour 6–10, 100 000 pour 11–15, 125 000 pour 16–20, 150 000 pour 21–25, puis +25 000 Ar par tranche de cinq. Aucun coefficient de rang ni bonus ou malus de présence au rendez-vous. La présence reste un indicateur.

## Preuves et limites

Le statut de décembre peut être confirmé dans le journal de preuves pour le conserver après un changement de statut en janvier. Sans cette confirmation, une période de décembre encore ouverte après le mois reste incomplète. Le rapprochement source doit être à jour à la date du calcul.

La date réelle provient du champ de début réel, les dates d’autonomie de l’historique de validation explicite. Les statuts ou dates manquants ne sont pas déduits d’une ancienneté. Les journées travaillées doivent avoir une activité ou une première connexion identifiable. Les absences partielles et les retenues d’absence restent à examiner selon le traitement déjà validé.

Les compteurs journaliers sont rapprochés des rendez-vous LPP par identifiant et date de prise. Les signatures utilisent la date de confirmation d’acquisition, qui peut différer de la date de rendez-vous. Un total quotidien sans références uniques confirmées ne suffit pas. Une preuve de rapprochement du mois, enregistrée après les preuves de signature, est requise. Les références doivent être opaques et renvoyer à un contrôle autorisé, sans nom de client. Une nouvelle preuve impose un nouveau rapprochement. Les annulations de preuve restent dans le journal. Les données manquantes, les attributions inconnues et les incohérences rendent l’estimation incomplète.

Le rapprochement communiqué dans la coordination distingue 46 lignes signées sur date de rendez-vous, dont 44 étiquetées LPP, et 31 signatures LPP dans les statistiques quotidiennes sur la période examinée. Les 44 lignes stockées comprennent, selon ce contrôle, 40 LPP et 4 autres campagnes. Les deux rendez-vous de novembre avec retour en décembre ne prouvent pas à eux seuls la date d’acquisition. Ces agrégats ne constituent pas une attribution individuelle. Le code de synchronisation associe uniquement le champ email source aux emails CRM non ambigus et filtre les campagnes LPP. Sans accès de lecture autorisé à la source, la cause exacte des lignes absentes ou non attribuées n’est pas établie. Aucun réimport ni rattachement n’est effectué.

Pour établir la correspondance, demander un export minimal autorisé contenant identifiant stable du rendez-vous, campagne, identifiant stable ou email de l’appelant, date de prise, date de rendez-vous, statut et date réelle de confirmation si elle existe. Comparer par identifiant, puis identité appelant unique, en séparant les campagnes et les dates. Les lignes ambiguës restent à confirmer. Aucun nom ou contact client ni montant de paie n’est nécessaire.

## Intégration et retour arrière

La proposition reprend uniquement la correction de référence manquante de PR86 dans Mon salaire. PR84 contient aussi cette ligne, mais ses règles de fermeture collective ne sont pas incluses. Lors d’une intégration future, conserver une seule déclaration `extraAppointments` et rebaser les changements de calendrier séparément. PR80, PR82, PR83 et PR85 restent indépendantes.

Avant toute publication, faire valider la convention de prorata, les preuves de statut et de source, le traitement des sortants et des absences, ainsi que les résultats des deux écrans. La migration est une proposition de recette. Ne pas l’appliquer en production sans accord explicite, sauvegarde et plan de retour. En cas de retour du code, conserver les preuves ajoutées et les instantanés. Préparer une migration corrective ciblée seulement après vérification des nouvelles catégories utilisées.
