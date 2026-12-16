# Messagerie privée Dot

## Accès

Le lecteur utilise la session Supabase dédiée déjà ouverte dans le profil navigateur de Dot. Aucun mot de passe ni jeton ne doit être transmis dans le fil GitHub. La session de ce profil doit rester privée.

Le point d’accès est `POST https://sfetljjrbwlxigcneiib.supabase.co/functions/v1/dot-api`. Les appels utilisent le jeton de session dédié et la clé publique du projet, comme le lecteur LPP existant. La clé serveur reste dans Supabase.

Les actions sont les suivantes.

- `dot-recipients` liste les destinataires autorisés.
- `dot-send` accepte `kind` (`message` ou `alert`), `recipientId`, `title`, `message` et `idempotencyKey`. Réutiliser la même clé pour un rejeu identique.
- `dot-inbox` renvoie au plus 100 réponses CRM non acquittées, avec leurs identifiants, auteur vérifié et date.
- `dot-reply` accepte `threadId`, `message` et `idempotencyKey`. Réutiliser la même clé en cas de doute sur l’envoi.
- `dot-ack` accepte `messageId`. Acquitter après traitement confirmé pour éviter de perdre une réponse.

Les droits sont `metrics.lpp.read`, `threads.publish`, `alerts.publish`, `threads.read` et `threads.reply`. Ils sont contrôlés côté serveur. La révocation consiste à désactiver l’identité dans `crm_dot_identities` ou le destinataire dans `crm_dot_recipients`. Aucun droit de paie ou d’administration n’est accordé.

## Lecteur et relève

Les fichiers `dot-reader.html` et `src/dot-reader.js` étendent le lecteur existant. Leur publication sur le site statique doit suivre le circuit de déploiement du site. Le lecteur affiche les commandes de messagerie après validation des droits.

Une relève peut appeler `dot-inbox` lors de chaque passage et acquitter uniquement les messages traités. Aucun réveil automatique de Dot n’est fourni par le serveur. La réutilisation de la session par une tâche planifiée pour ces nouvelles commandes reste à vérifier depuis Dot.

## Validation réelle

Demander à Dot de publier un message de vérification sans données métier pour Wael, puis de rejouer exactement la même publication. Wael répond dans le panneau CRM. Dot lit la réponse, répond dans le même fil puis l’acquitte. Vérifier avec un autre compte que le fil et son badge restent invisibles. Révoquer ensuite l’accès de test et vérifier le refus. Ne publier aucune alerte métier automatique.

## Mise en service

La migration `20261216075042_dot_private_threads.sql` ajoute les fonctions et colonnes nécessaires. La migration `20261216081305_dot_validate_alert.sql` permet la validation explicite d’une alerte prise en charge. La version 6 de `dot-api` conserve la vérification JWT. L’identité LPP existante a reçu les droits de messagerie et seul Wael est activé comme destinataire. Anna et Myriam restent désactivées.

Le lecteur hébergé doit être mis à jour avec les deux fichiers ci-dessus. Le widget du CRM demeure dans la branche de refonte jusqu’à son déploiement distinct.
