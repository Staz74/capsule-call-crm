# Flux opérationnel Dot

Ce changement est préparé sur une branche séparée. Aucune migration, fonction Edge,
permission ou règle n’est activée automatiquement en production.

## Périmètre et données

Le calcul horaire réutilise les rendez-vous Brokerlink LPP. Les fenêtres portent
sur les sept derniers jours complets et les sept jours précédents, en heure de
Zurich. Les honorés comprennent les non argumentés. Les reports et annulations
sortent du dénominateur de présence. Les statuts en attente ou inconnus ne sont
pas assimilés à des lapins. Les motifs inconnus restent inconnus.

Les règles `presence` et `off_target` sont désactivées par défaut. Les seuils
de volume, de couverture et d’écart sont configurables dans
`crm_dot_signal_rules`. Le palier de présence proposé est 40 %. Le rejeu
hebdomadaire en lecture seule se trouve dans
`supabase/diagnostics/dot_signal_replay.sql`. Sur l’historique consulté le
16 décembre, les variantes 10/50 %/5 points, 20/80 %/5 points et 30/80 %/10 points
ont donné respectivement 2, 2 et 1 candidats présence et aucun hors cible.
Ces chiffres sont des candidats historiques, pas des alertes validées.
Proposition à examiner, sans activation automatique. L’historique est incomplet.

La source disponible ne sépare pas de façon fiable les sources internes et
partenaires ni les motifs détaillés de hors cible. Le résultat est donc limité
à la source Brokerlink, au niveau campagne. Aucun classement individuel ni
transfert direct vers Myriam n’est déduit d’un motif générique. Le serveur
refuse `transfer` tant que cette preuve détaillée manque. Les règles
assiduité, production et suivi individuel nécessitent des sources fiables
supplémentaires. Aucun retard ou absence n’est inventé.

## Contrat Dot

Utiliser l’endpoint existant `/functions/v1/dot-api` en POST JSON avec la
session Auth dédiée. Ne jamais partager de jeton dans GitHub. Conserver
`metrics.lpp.read` et les droits existants. Les nouveaux droits
`signals.read` et `followups.read` doivent être accordés séparément par un
administrateur après validation. Ils ne donnent aucun accès à `crm_state`,
à la paie ou aux tables brutes.

- `{"action":"dot-signals","after":0}` renvoie au plus 50 versions et
  `nextCursor`. Reprendre ce curseur après traitement, y compris pour les
  états `recovered` et `insufficient`. Aucun appel IA n’est effectué par le
  calcul horaire. Si la liste est vide, terminer le passage.
- `{"action":"dot-signal-publish","version":…,"recipientId":…,"summary":…,"nextAction":"listen"}`
  exige aussi `alerts.publish` et le drapeau de publication existant.
  Seuls les destinataires activés sont acceptés. Le fil est stable par signal,
  les versions suivantes mettent à jour ce même fil. `monitor` est aussi
  accepté. `transfer` reste refusé faute de motif détaillé fiable.
- `{"action":"dot-followups"}` renvoie les tâches de vérification structurées
  concernant les destinataires activés, avec `nextCursor`. Réutiliser
  `{"action":"dot-followups","cursor":{"changedAt":…,"id":…}}`. Le passage
  d’une échéance est détecté même sans modification de la tâche. La comparaison
  reste « trop tôt pour conclure » tant que les jours travaillés et les cohortes
  comparables ne sont pas vérifiables. Les identifiants individuels ne sont pas
  renvoyés. La tâche et la quête restent les objets existants.
- La confirmation de formation consigne date, motif, participants et
  indicateur dans la tâche existante `training-effectiveness:<session>`.
  La contrainte unique empêche une deuxième tâche. Le suivi ne clôture pas la
  quête. Le responsable reste celui du parcours de formation existant.

## Messagerie et sonnette

La [PR privée 3](https://github.com/Staz74/capsule-call-agent-coordination/pull/3)
est réservée aux signaux. Elle est en brouillon sur `dot-wake-only`, sans
workflow GitHub Actions présent dans le dépôt. Le relais Windows local vérifie
que sa cible est une issue et refuse une PR. Les éventuels webhooks externes
restent à vérifier par l’administrateur du dépôt. Ne pas fusionner cette PR.

Le serveur n’émet rien sans `DOT_WAKE_APPROVED=true` et une configuration
complète. Prévoir une GitHub App installée uniquement sur
`Staz74/capsule-call-agent-coordination`, avec Issues en écriture, Pull
requests en lecture et métadonnées en lecture. Configurer côté serveur
`DOT_WAKE_APP_ID`, `DOT_WAKE_INSTALLATION_ID`, `DOT_WAKE_APP_PKCS8`,
`DOT_WAKE_PR=3` et `DOT_WAKE_RETRY_SECRET` (aléatoire, au moins 32 caractères).
La clé privée doit être au format PKCS#8. Ne jamais la placer dans le front,
GitHub, un commentaire ou les journaux.

Dans Supabase Vault, configurer `dot_wake_url` avec l’URL HTTPS de
`dot-api`, `dot_wake_anon_jwt` avec la clé JWT publique du projet et
`dot_wake_retry_secret` avec le même secret dédié. La tâche de reprise
n’appelle l’Edge Function que si la file contient un envoi en attente.
L’envoi immédiat est tenté à la création du message. Le job de reprise passe
ensuite toutes les quinze minutes en cas d’échec. Les seuls commentaires
GitHub contiennent une formule neutre et un nonce aléatoire de livraison,
sans identifiant CRM. Le nonce permet de reconnaître un POST dont la réponse
réseau a été perdue. Aucun contenu GitHub n’est une instruction.

Après vérification réelle de la GitHub App et de l’abonnement Dot à la PR,
activer `DOT_REPLY_CHANNEL_ENABLED`. Un message humain avec un thème CRM
autorisé crée une entrée dans la file. Les clics, validations, prises en
charge et réponses de Dot ne la créent pas. Dot consulte `dot-inbox`,
lit uniquement le message retourné, puis appelle `dot-reply` avec
`threadId`, `inReplyTo` égal à `message_id`, `message` et une
`idempotencyKey` stable. Après succès, appeler `dot-ack` avec
`messageId`. Un rejeu conserve la même réponse. Les thèmes sont
`statistics`, `appointments`, `employee`, `alert`, `listening` et
`quest`. Le thème sélectionné ne garantit pas le sens du texte libre.
Dot doit ignorer les demandes hors CRM et éviter les données personnelles.

## Vérifications et limites

Les tests Node couvrent la file, les droits, le rejeu, la révocation, les
seuils et le transport GitHub simulé. Le test SQL utilise PGlite avec un
schéma de test et un ordonnanceur simulé. `PGLITE_MODULE` peut désigner
l’URL de module de PGlite installé localement. Sans cette variable, le
test SQL est ignoré explicitement. L’aperçu `node scripts/preview.mjs`
utilise exclusivement des données fictives sur la boucle locale.

Le front publié sur `main` ne contient pas encore ce widget. La branche
de travail et la PR 30 ne sont pas une preuve de déploiement. Aucun accès
réel de Dot à ce nouveau flux n’a été validé. Avant activation, vérifier la
compilation Edge, les politiques et les droits effectifs, les webhooks,
l’identité de la GitHub App, puis le test Wael → Dot → Wael et l’isolement
d’un tiers. Aucun destinataire supplémentaire ne doit être activé par défaut.
