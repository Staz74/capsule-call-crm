# Dot conversation

`sources/jump.png` et `sources/talk.png` sont les planches illustrées créées à partir de la référence visuelle Hwang Choon du CRM. Les dessins présentent de légères variations par rapport aux ressources originales.

`jump/00.png` à `23.png` et `talk/00.png` à `11.png` sont les poses transparentes de 200 × 200 pixels, alignées sur le niveau des pieds. Le script `scripts/build-dot-conversation-frames.ps1` extrait les poses des planches.

Le lecteur `src/dot-conversation-motion.js` synchronise les poses et la trajectoire. Les préférences de mouvement réduit désactivent les séquences animées.

La conversation réutilise les regards originaux de `sprites/look/`. Le saut utilise `jump-v2/`, extrait de `sources/jump-v2.png`. Les poses `expressions-v2/`, issues de `sources/expressions-v2.png`, servent de secours si les regards originaux sont indisponibles. Les planches v2 ont été créées à partir de la référence du personnage existant.

Pour l’aperçu local, lancer `node scripts/serve-dot-conversation-preview.mjs` avec l’aperçu CRM 8787 actif. L’aperçu 8794 réutilise le CRM et son transport fictif en lecture seule. `node scripts/test-dot-conversation-browser.mjs` vérifie les interactions dans Chrome.
