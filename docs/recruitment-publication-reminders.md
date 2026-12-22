# Rappels de publication

L’écran reste dans **Recrutement → Annonces de recrutement**. Les canaux sont fixes, les rappels sont suivis par poste et la publication reste manuelle. Les repères et cadences se modifient dans **Modifier le canal**.

Les rôles existants admin et RH disposant du module Recrutement ont les mêmes actions dans cet écran. Les autorisations sont vérifiées par les fonctions SQL et les politiques de lecture. Les autres accès du CRM restent inchangés.

Les annonces existantes ne sont ni supprimées ni réactivées par la migration. Les annonces non rattachées restent consultables et peuvent être liées explicitement. Les renouvellements préservent l’identifiant et le compteur de l’annonce. Une vérification sans changement crée un relevé de delta nul. Les commentaires Facebook ont un compteur distinct des candidatures.

## Vérification locale

`node --test tests/recruitment-publications.test.cjs tests/recruitment-v2-view.test.mjs tests/recruitment-wiring.test.mjs`

Le test PostgreSQL isolé en mémoire `tests/recruitment-publications-postgres.mjs` utilise PGlite. Installer cette dépendance dans un environnement de recette ou renseigner `PGLITE_MODULE` avec le chemin absolu de son point d’entrée. Le test simule les identités SQL et ne contacte aucune base distante.

## Livraison ultérieure

Appliquer la migration avant le front après validation. Le front conserve l’écran précédent si la nouvelle fonction SQL est absente. Ne pas supprimer les tables de suivi lors d’un retour arrière du front. Vérifier le compte RH réel avant de valider la recette d’accès. Aucun secret de site d’emploi n’est enregistré.

## Revue du 22 décembre

Une nouvelle annonce confirmée désactive l’ancienne annonce interne du même canal et poste. Le renouvellement conserve son identifiant et son compteur. Le suivi d’un dépôt en validation conserve une prochaine date de contrôle. Modifier la cadence recalcule les échéances depuis le dernier événement, sauf le suivi déjà fixé d’un dépôt en validation. Les liens externes restent sous contrôle humain.

Les modifications d’annonce et les transitions d’entretien passent par des fonctions serveur réservées aux responsables du calendrier. La validation d’un entretien et le statut du candidat sont écrits ensemble. Les tests isolés couvrent le renouvellement, le rejeu, la cadence, les commentaires et les transitions.

Le transfert vers la fiche candidat existante est transactionnel, avec contrôle des droits candidats et des archives. Le test `tests/recruitment-handoff-postgres.mjs` vérifie deux connexions concurrentes, un échec au moment du lien et le retour arrière. Le passage complet vers collaborateur et onboarding reste à vérifier de bout en bout. Les tests PGlite simulent les identités et ne prouvent pas les droits des comptes réels. Aucun changement de production n’a été réalisé. Une recette navigateur complète avec deux sessions et les droits réels reproduits reste nécessaire avant livraison.

Recette Chromium du composant sur adaptateur fictif 	ests/recruitment-publications-browser.mjs avec CHROME_BIN défini. Elle vérifie deux contextes, édition, publication, commentaires et annulation. Le parcours complet du CRM authentifié reste à vérifier.


## Transfert et arrivée

Un conflit de métier entre annonce, candidat et fiche liée bloque le transfert avant écriture. Une confirmation d’arrivée utilise la transaction `crm_candidate_confirm_arrival` pour enregistrer ensemble candidat, collaborateur et historique. Les identifiants sont vérifiés dans les actifs et les archives. Le rejeu conserve la fiche existante.

La migration complémentaire `20261222113000_recruitment_arrival_atomic.sql` doit précéder le front. Le test `tests/recruitment-handoff-postgres.mjs` exécute les fonctions de transmission, d’arrivée et d’archivage/restauration dans PostgreSQL local, avec deux connexions et des droits simulés. Le parcours navigateur authentifié complet et les droits des comptes réels restent à valider avant livraison.
