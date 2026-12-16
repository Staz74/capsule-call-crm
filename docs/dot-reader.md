# Lecteur LPP privé pour Dot

Le lecteur statique est publié à `https://capsule-call.com/dot-reader.html` par le site GitHub Pages déjà utilisé par le CRM. Le formulaire n’affiche aucune donnée avant connexion; la lecture passe uniquement par `dot-api` avec l’action `metrics-lpp`, qui vérifie le JWT Supabase et le scope `metrics.lpp.read`. Le compte Dot ne doit pas être un profil CRM.

La page stocke le jeton d’accès et le jeton de renouvellement dans `localStorage` sur le profil du navigateur cloud qui se connecte. Ils ne sont pas transmis à ChatGPT, Codex, GitHub, ni affichés dans la page. Ce stockage de navigateur n’est pas un coffre de jetons certifié. Le profil doit être dédié et non partagé; la révocation de l’identité Supabase bloque l’accès à l’API. Il reste à vérifier que Dot retrouve le même profil lors de ses tâches planifiées.

La page ne donne pas de droit de lecture supplémentaires. Un compte Auth absent du registre `crm_dot_identities`, désactivé ou dépourvu du scope requis reçoit un refus. La paie, les salaires, `crm_state`, les informations individuelles et les données client ne sont pas affichés. La page ne permet aucune écriture métier.

Le domaine `capsule-call.com` est déjà dans l’allowlist CORS de `dot-api`; la clé publishable provient de la configuration client déjà présente dans `src/supabase-config.js`. Cette clé est publique par conception. Aucun nouveau service ou abonnement n’est utilisé.
