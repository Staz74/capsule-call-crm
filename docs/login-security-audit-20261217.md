# Audit de la connexion Capsule Call

## Constats du 17 décembre 2026

- Le serveur utilise Supabase Auth pour créer et modifier les comptes. Les mots de passe ne doivent jamais être lisibles par un administrateur.
- Le générateur client utilise `crypto.getRandomValues`. La fonction de gestion accepte également des mots de passe saisis manuellement, de 8 à 72 caractères.
- Aucun indicateur de changement obligatoire au premier accès n’a été retrouvé dans les chemins examinés. Sur les comptes Auth consultés en lecture seule, aucun des indicateurs recherchés n’était renseigné.
- L’alerte Chrome peut concerner un mot de passe réutilisé et compromis ailleurs. Elle ne démontre pas une fuite de Capsule Call. L’origine exacte reste à déterminer à partir de l’alerte du navigateur et des journaux disponibles.
- Aucun mot de passe, jeton ou hachage n’a été extrait pendant cet audit. L’examen des chemins de connexion et de gestion des comptes ne constitue pas un audit exhaustif des secrets historiques.

## Renouvellement proposé

1. Demander aux personnes concernées de vérifier l’identifiant indiqué dans Chrome et de choisir un mot de passe unique. Ne jamais le transmettre dans un tableur ou un message.
2. Inventorier les comptes inactifs et de démonstration, puis faire valider leur traitement par un administrateur.
3. Préparer un changement obligatoire à la première connexion, avec contrôle côté serveur et accès limité tant que le changement n’est pas effectué. Tester les deux parcours et la récupération en recette avant activation.
4. Organiser le renouvellement par vagues. Révoquer les sessions concernées avec les mécanismes Supabase pris en charge. Un jeton d’accès déjà émis peut rester valide jusqu’à son expiration.
5. Vérifier les journaux d’authentification et la disponibilité de la protection contre les mots de passe compromis sur le forfait actuel. Aucun changement de forfait n’est engagé.

Ce lot graphique ne modifie aucun compte, mot de passe, rôle ou session.

Références : [Supabase Auth](https://supabase.com/docs/guides/auth/password-security), [gestion des sessions](https://supabase.com/docs/guides/auth/sessions).
