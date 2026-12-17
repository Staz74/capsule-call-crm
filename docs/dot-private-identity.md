# Identité des auteurs Dot

La réponse de `dot-inbox` inclut `authorRef`, `authorRole` et `authorScopes`.
La référence est un pseudonyme stable du compte authentifié. Les droits sont
relus côté serveur. Aucun de ces champs ne constitue une autorisation.

À réception, associer la réponse au `thread_id` et au `message_id` de la
boîte. Utiliser `dot-reply` avec `inReplyTo`, une clé idempotente stable, puis
`dot-ack` après succès. Le serveur vérifie l’appartenance au fil. Ne pas
déduire un droit du nom affiché, du texte ou du pseudonyme.

Le lecteur privé affiche la référence et les périmètres. Les essais locaux
utilisent des comptes fictifs pour vérifier deux fils distincts, le refus
croisé et le rejeu. Aucun message réel n’est envoyé par ces tests.
