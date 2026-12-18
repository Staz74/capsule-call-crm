# Mise en service du cycle qualité

Appliquer dans l’ordre les migrations `20261217094338_quality_training_cycle` puis
`20261218030358_quality_closure_dot_followup` et
`20261218034500_training_private_pdf_access`, déployer `dot-api` avec JWT,
puis publier le front. La relance Dot reste désactivée par défaut et aucun
compte ne reçoit automatiquement `followups.relaunch`.

## Retour arrière

Revenir au commit précédent du front et à la version précédente de `dot-api`
si nécessaire. Pour neutraliser la création de relances, appliquer cette
correction côté serveur avec un compte d’administration :

```sql
update public.crm_dot_training_relaunch_settings set enabled = false;
update public.crm_dot_identities
set scopes = array_remove(scopes, 'followups.relaunch')
where 'followups.relaunch' = any(scopes);
```

Les formations, observations, tâches, quêtes et liens déjà enregistrés sont
conservés. Une correction de schéma éventuelle doit être une migration
inverse ciblée après inspection des données. Ne pas supprimer les tables ou
réinitialiser le projet. La clôture qualité est contrôlée par
`crm_quest_training_closure_guard` et les contrôles individuels par
`crm_training_control_resolution_guard` ; en cas d’incident avéré, leur
désactivation temporaire doit être consignée et suivie d’une vérification
des clôtures concernées.

Pour retirer uniquement l’accès de lecture aux PDF liés, supprimer la
politique `crm_training_linked_pdf_read` sur `storage.objects` dans une
migration corrective. Les PDF et leurs associations restent conservés.

## Recette métier

Dans Qualité & Coaching, confirmer la problématique à l’écoute. Associer le
PDF privé existant dans Documents ou choisir la formation validée dans la
bibliothèque. Dans Formations & Agenda, indiquer les présents et la date
réelle, choisir l’indicateur et l’échéance du contrôle. Anna retrouve une
réécoute par présent dans Tâches & Actions et dans la quête. Elle documente
une écoute ultérieure, indique le résultat comportemental et termine la tâche.
La clôture de la quête dépend des contrôles, tandis que le bilan statistique
reste indépendant.

La relance automatique exige un seuil de comparaison approuvé, un bilan
éligible et une vérification depuis le véritable accès cloud de Dot avant
d’activer le réglage et la portée dédiée.
