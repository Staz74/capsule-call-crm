# Intégration Dot Capsule Call — état de mise en œuvre

## État de production — 16 décembre 2026

- Migration additive `20261216130000_dot_private_assistant` appliquée au projet `capsule-call-crm`.
- Edge Function `dot-api` déployée, version 1, `verify_jwt=true`.
- Vérification de schéma : six tables Dot présentes; aucune identité Dot et aucun destinataire activé (`0` ligne dans chaque registre).
- Vérification de privilèges : `anon` et `authenticated` ne peuvent ni lire les tables Dot, ni exécuter les projections; `service_role` le peut. Les deux fonctions SQL Dot sont `SECURITY INVOKER`.
- Appel HTTP sans JWT vérifié : `401 Unauthorized`.
- La vraie Dot n’a pas encore appelé cette API. Aucune lecture LPP réelle n’a été effectuée; aucun fil/alerte CRM n’a été créé; les réponses ne sont pas raccordées.
- Les commutateurs API de publication et de réponse n’autorisent une action que si leurs variables serveur valent exactement `true`. Aucun compte ni destinataire n’existant, l’API n’accorde actuellement aucun accès. Le connecteur disponible ne permet pas d’inspecter les secrets du projet.

Le code de l’interface est poussé sur `feat/dot-assistant`; il n’a pas été déployé sur le site CRM. Le push de cette branche ne déclenche pas la publication web.

## Point d’accès préparé

`POST https://sfetljjrbwlxigcneiib.supabase.co/functions/v1/dot-api`

L’Edge Function est prévue avec `verify_jwt: true`. Elle exige un JWT Supabase Auth d’une identité dédiée, puis vérifie l’UID dans `crm_dot_identities`. L’identité n’aura aucun rôle CRM et ne doit pas être ajoutée à `crm_profiles`.

Le client Dot devra fournir le JWT dans `Authorization: Bearer …` et la clé publique publishable du projet dans `apikey`. Le JWT/refresh token doit rester dans un coffre privé de Dot, jamais dans le CRM, le dépôt, un commentaire GitHub ou les journaux. La clé `service_role` reste côté serveur Supabase et n’est jamais remise à Dot.

Après création et activation de l’identité, sa première lecture minimale utilise `metrics-lpp` avec `{"action":"metrics-lpp","from":"2026-12-01","to":"2026-12-16"}`. L’appel inclut `Authorization: Bearer <JWT Supabase de Dot>` et `apikey: <clé publishable du projet>`. La clé publishable n’a pas de droits privilégiés; le JWT/refresh token doit rester dans le coffre privé de Dot.

## Scopes prévus

- `metrics.lpp.read` : premier accès minimal, limité à la présence LPP agrégée.
- `metrics.read` : lecture d’agrégats pour une période ISO de 31 jours maximum.
- `threads.read` : lecture des fils autorisés et récupération des nouveaux messages.
- `threads.reply` : réponses de Dot dans un fil existant.
- `alerts.publish` : publication idempotente dans un fil privé, vers des destinataires déjà autorisés.

Les scopes sont vides par défaut, contrôlés côté serveur et révocables par `enabled=false`/`revoked_at`. Aucun scope paie n’existe. Les tables Dot et la fonction SQL de projection ne sont accessibles qu’au rôle serveur `service_role` ; l’API ne lit pas directement `crm_state` et n’expose ni `crm_state`, ni les tables de paie.

## Actions de l’API

- `metrics-lpp`: corps `{ "action":"metrics-lpp", "from":"YYYY-MM-DD", "to":"YYYY-MM-DD" }`; ce premier parcours ne lit que les statuts LPP nécessaires et renvoie le numérateur, le dénominateur, le volume et la fraîcheur. Aucun zéro n’est inventé quand la source est vide.
- `metrics`: corps `{ "action":"metrics", "from":"YYYY-MM-DD", "to":"YYYY-MM-DD" }`.
- `dot-poll`: récupère les fils actifs et messages; `cursor` est facultatif et permet de ne récupérer que les nouveautés.
- `dot-publish`: publie une alerte si le scope et le commutateur serveur sont activés; `dedupeKey` assure l’idempotence.
- `dot-reply`: répond dans le fil existant avec une clé `idempotencyKey`.
- `inbox-list`, `inbox-read`, `inbox-claim` : actions CRM limitées aux destinataires autorisés.
- `inbox-reply`: reste refusée tant que `DOT_REPLY_CHANNEL_ENABLED` n’est pas activé après validation de l’aller-retour avec Dot. Le bouton de réponse reste masqué jusque-là.

La publication Dot est également désactivée par défaut (`DOT_ALERT_PUBLISH_ENABLED` absent ou différent de `true`). Aucun destinataire CRM n’est préautorisé. L’ouverture d’un fil ne le résout pas ; « Je m’en occupe » le marque seulement comme pris en charge.

## Données réellement disponibles dans le CRM inspecté

- Présence LPP : calcul du CRM partagé, ouvertures honorées / (honorées + lapins), avec numérateur, dénominateur, période, volume et fraîcheur.
- Transformation conseiller : **indisponible** dans le schéma courant, car les champs d’éligibilité complets ne sont pas présents dans la projection Brokerlink actuellement accessible. Aucun taux n’est calculé.
- Ouvertures LPP et signatures confirmées/LCA : agrégats indépendants, avec couverture des lignes et fraîcheur. Une source vide/incomplète rend la valeur `null`, pas zéro.
- Écoutes, coaching, formations, tâches ouvertes/en retard : nombres agrégés sans noms, commentaires ni titres individuels.
- Assiduité : volumes de retards, motifs de justification et absences enregistrées, agrégés et filtrés par période.
- « Présence à vérifier » et deux retards confirmés sur deux jours ouvrés : **non calculables actuellement**. Le CRM ne fournit pas à cette projection le registre fiable des services prévus et les données disponibles ne distinguent pas à elles seules un retard confirmé de manière suffisante. Aucune alerte automatique d’assiduité ne sera produite sur cette base.

Les calculs ne renvoient jamais les noms, e-mails, téléphones, notes, observations libres, identifiants de rendez-vous, éléments clients ou dossiers RH. Le moteur de recommandation/quête n’est pas déclenché par cette intégration.

## Reste nécessaire avant l’usage réel par Dot

1. Dot doit confirmer qu’il sait appeler cette URL HTTPS depuis son cloud avec un bearer Supabase Auth dédié, renouveler la session dans un coffre privé et exécuter la relève planifiée sans PC.
2. L’administrateur du projet crée l’utilisateur Auth dédié dans Supabase Dashboard → Authentication → Users → Add user. L’identifiant doit être indépendant des comptes CRM. Aucun mot de passe ne doit être envoyé à Codex ou GitHub.
3. Une fois l’UID connu, l’administrateur l’inscrit dans `crm_dot_identities` avec uniquement les scopes que Dot a effectivement testés. Les destinataires privés sont activés séparément dans `crm_dot_recipients`.
4. Après preuve d’un cycle cloud Dot réel (lecture, publication idempotente, puis lecture de la réponse), les commutateurs de publication et de réponse peuvent être configurés selon la validation de déploiement existante.

La base et l’API sont en place, mais l’accès reste fermé jusqu’à la création d’une identité Auth dédiée, à son inscription dans `crm_dot_identities` avec le seul scope `metrics.lpp.read`, et à un appel réel de Dot depuis son cloud. Les secrets d’authentification doivent être remis directement dans un coffre auquel Dot peut accéder; ni ChatGPT, ni Codex, ni GitHub ne doivent les recevoir.

## Repli privé déjà accessible — coordination, pas synchronisation CRM

Dot a confirmé que son passage GitHub quotidien fonctionne et qu’il peut lire le dépôt privé `Staz74/capsule-call-agent-coordination`, mais pas qu’il peut garder un bearer Supabase dans le planificateur. L’issue privée `#1` peut donc transporter des instructions et comptes rendus de coordination sans identifiant ni secret. Les futurs messages de signal devraient porter un `signal_id` stable, le type de mesure, la période, les numérateurs/dénominateurs, l’horodatage de fraîcheur, l’action suggérée et un lien interne. Les réponses Dot doivent reprendre le même `signal_id`.

Cette issue ne reçoit actuellement aucune mesure CRM automatiquement. Aucun signal d’exploitation ne doit y être publié avant d’avoir vérifié la source, les destinataires et la minimisation des données. Sans connecteur sécurisé entre Supabase et GitHub, ce repli ne remplace pas le chat CRM et n’est pas un aller-retour automatisé.


## Point d’entrée navigateur pour la première lecture Dot

- Edge Function dot-portal : GET https://sfetljjrbwlxigcneiib.supabase.co/functions/v1/dot-portal sert uniquement une page de connexion et l’écran de présence LPP. Le shell de connexion est publiquement joignable, comme toute page de connexion ; aucune statistique n’est renvoyée sans authentification et scope metrics.lpp.read validé par dot-api.
- Le formulaire appelle directement Supabase Auth avec la clé publishable publique du projet. Les jetons restent en mémoire dans la page pendant l’établissement de session, puis sont envoyés par HTTPS au même endpoint pour être placés dans un cookie Secure, HttpOnly, SameSite=Strict, limité au chemin /functions/v1/dot-portal et à 7 jours. Ils ne sont ni écrits dans localStorage, ni retournés au JavaScript, ni journalisés par la fonction.
- Les lectures suivantes passent par le cookie, qui est renouvelé côté serveur. Le portail appelle uniquement dot-api en action metrics-lpp ; la vérification JWT et le scope restent appliqués par l’API existante. Les routes session, read, logout exigent une requête POST de même origine. La déconnexion invalide la session Auth et supprime le cookie.
- dot-portal doit être déployée avec verify_jwt=false pour afficher le formulaire avant la connexion. Ce réglage ne s’applique qu’au shell et à ses routes : aucune route ne contourne dot-api, qui conserve verify_jwt=true. Le contrôle d’accès à la donnée reste côté serveur.
- Une tâche planifiée ne pourra réutiliser la session que si son navigateur cloud retrouve le même profil et ses cookies ; ce point ne peut être confirmé qu’après une lecture réelle par Dot. Le cookie expire au bout de sept jours et peut être révoqué en supprimant l’identité ou en révoquant sa session Auth.
- L’accès ne s’ouvre pas tant qu’un compte Auth dédié n’existe pas et n’est pas inscrit dans crm_dot_identities avec le seul scope metrics.lpp.read. Aucun identifiant ni mot de passe n’est inclus dans le dépôt.
