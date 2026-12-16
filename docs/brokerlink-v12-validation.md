# Validation — état au 16 décembre 2026

## Réalisé localement

- Normalisation des rendez-vous et feedbacks V1.2, pagination vérifiée, rapprochement par identifiant stable et par e-mail, lecture des deux cohortes.
- Migration préparée pour les colonnes, les restrictions de lecture des nouvelles campagnes, les exclusions qualité et la rotation des fenêtres historiques. Le périmètre LPP des lectures existantes est conservé.
- Vue Analyse, Agenda et Journal avec filtres, détails, comparaison et lien depuis la fiche collaborateur. Données fictives uniquement dans l’aperçu de test.
- Projet Supabase pilote isolé uniquement : extension des fonctions de fil privé appliquée. Les anciennes identités restent désactivées.

## Tests

- 92 tests Node CRM réussis, dont normalisation, pagination, déduplication, périodes et taux.
- 12 tests du pilote réussis, dont 3 tests SQL PGlite. Les identités de ces tests SQL sont simulées.
- Migration CRM testée sur schéma minimal en mémoire, avec Vault, cron et HTTP simulés. Cela ne constitue pas un test sur le schéma hébergé.
- Vérification Deno de la synchronisation avec SDK remplacé par un stub hors ligne. Le contrôle avec le SDK réel est bloqué par l’accès à JSR.
- Aperçu navigateur fictif contrôlé aux formats 1920 × 1080, 1366 × 768 et 1280 × 800. Captures Analyse et Journal dans le dossier local `work/brokerlink-preview`.

## Conditions non satisfaites

- Aucun appel réel à Brokerlink, aucun import historique ni contrôle des limites de débit en conditions réelles. Vérifier l’API et les permissions hébergées en recette.
- Les filtres et les calculs historiques des autres modules restent à comparer sur un même jeu réel. Les rémunérations réelles n’ont pas été testées ni modifiées. Le nom client n’est pas conservé.
- Les liens directs vers une écoute, une tâche, une quête ou une formation depuis un feedback restent à raccorder aux parcours existants. Aucune association métier automatique n’est créée.
- L’analyse opérationnelle Dot reste un moteur local sur données fictives. Il manque la validation des seuils réels, les sources et le traitement de confiance hébergé, ainsi que les actions métier de suivi autorisées.
- Le fil SQL est testé localement avec identités simulées. L’aller-retour depuis Dot avec une identité dédiée active reste à démontrer. Les comptes précédents ont été révoqués. L’espace Dot complet n’a pas été développé, conformément au jalon demandé.
- La planification autonome et les quotas de Dot restent à confirmer depuis son cloud. Aucun nouvel abonnement n’a été créé.
- Aucun déploiement CRM, aucune modification de salaires, aucun message à l’équipe. Les modifications locales préexistantes ont été conservées.

## Avant toute mise en production

Faire relire les calculs, tester le schéma et les politiques avec de vrais comptes limités en recette, vérifier les résultats d’un import contrôlé et les écarts avec les instantanés existants. Tester la paie sans écriture. Valider le fil depuis Dot et le destinataire de test avant de construire l’espace Dot. La procédure de retour arrière figure dans `brokerlink-v12-audit.md`. La mise en production exige une autorisation explicite.
