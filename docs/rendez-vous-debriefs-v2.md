# Rendez-vous & Débriefs — audit et guide de validation

## Périmètre et état constaté

La branche réutilise la synchronisation Brokerlink, la table `crm_brokerlink_appointments`, les profils CRM et les outils Qualité, tâches, quêtes et formations. Le nouveau menu utilise les accès Performance ou Qualité déjà accordés. Le métier opérationnel ne confère aucun droit supplémentaire.

L’inspection en lecture seule du projet hébergé le 16 décembre a constaté 829 rendez-vous synchronisés, des colonnes historiques et la fonction de synchronisation déployée en version 22. La migration V1.2 de ce lot n’est pas appliquée. Aucun appel réel à Brokerlink n’a été exécuté pendant cette mission.

| État | Éléments |
|---|---|
| Existants | Synchronisation, identifiants stables, accès CRM, statistiques quotidiennes, parcours qualité et formation |
| Complétés | Normalisation des débriefs, deux cohortes de dates, rapprochement, actualisation des données modifiées, cinq vues et filtres |
| Nouveaux | Matrice, comparaison prudente, graphiques interactifs, préparation d’une investigation via les tâches existantes |
| Non disponibles | Enregistrements, commentaires libres, coordonnées clients, historique complet des modifications, attribution fiable des ouvertures aux conseillers |

## Flux

Brokerlink appointments → fonction existante brokerlink-sync → normalisation par identifiant → table existante → lecture sous RLS et exclusions qualité → couche de calcul commune → cinq vues. Les statistiques daily-stats restent séparées. Les identifiants clients et les textes libres ne sont pas conservés. Un rendez-vous absent d’une réponse ne provoque pas de suppression. Les fenêtres sont limitées à 92 jours. Les rendez-vous déplacés sont rapprochés par identifiant et les anciens débriefs sont revus par rotation.

La rotation historique ne garantit pas une découverte immédiate des modifications anciennes. La source ne fournit pas de filtre de modification. La date de dernière synchronisation indique le dernier lot réussi, pas une vérification instantanée de chaque rendez-vous historique.

## Correspondance des champs

| Source | Usage |
|---|---|
| id, pris_le, date_rdv, heure | Identité, cohortes et calendrier |
| email, conseiller_email, conseiller | Liaison aux collaborateurs et nom de cabinet si fourni |
| campagne, type, statut.value | Segmentation et résultats |
| feedback.contact, argumentation, resultat | Présence, argumentation et signatures déclarées |
| feedback.motif, raison_non_signe, impossible_precision, argumentation_non_raison | Motifs et exclusions |
| feedback.deplace_par, deplace_date, deplace_heure, delai_date, delai_heure | Origine du report et réponse attendue |
| feedback.submitted_at, source | Date du débrief et couverture interne ou partenaire |

Les valeurs stables sont utilisées pour calculer. Les libellés servent à l’affichage. Un champ absent reste inconnu. Les partenaires ne remplissent pas nécessairement tous les champs.

## Règles

Les résultats définitifs excluent les rendez-vous futurs, les annulés, les reports sans résultat et les refus qualité. Les compteurs de catégories permettent d’examiner ces éléments séparément. Les dates sont évaluées dans le fuseau Europe/Zurich. Les taux sans dénominateur sont indisponibles.

Les comparaisons exigent une couverture confirmée et des compositions proches par campagne, type et source. Le seuil de dix observations et la tolérance de dix points de composition sont des propositions descriptives. Ils ne déclenchent aucune alerte et nécessitent validation avant tout usage opérationnel automatique. Les volumes faibles de la matrice sont atténués.

Une signature déclarée ne constitue pas une ouverture effective. La relation rendez-vous, conseiller ayant traité le dossier et date de comptabilisation reste à confirmer avec Brokerlink. Les ouvertures daily-stats sont attribuées au téléprospecteur selon la source existante.

## Parcours qualité

Ouvrir un indicateur, sélectionner deux cas représentatifs et un cas de comparaison dans le journal, puis préparer une tâche existante avec les références. Ouvrir les écoutes dans Qualité & coaching et confirmer ou écarter la lacune. Après confirmation, utiliser les groupes existants, l’agenda des formations et les quêtes autorisées. La formation réalisée ne clôture pas automatiquement le problème. Contrôler séparément le comportement entendu et l’évolution du KPI.

Les liens ouvrent les modules existants. Aucune écoute n’est lancée depuis Brokerlink et aucune quête n’est créée automatiquement. La création de tâche reste une action explicite. Le lien avec les identifiants est préparé dans sa description, sans nouvelle relation métier structurée.

## Dot

La fonction pure `dotAppointmentProjection` prépare uniquement des agrégats et réutilise les calculs du CRM. Aucun endpoint Dot ni droit supplémentaire n’est activé. L’accès existant à la présence LPP reste inchangé. Les lectures individuelles, croisées, qualité et formations requièrent une interface serveur autorisée et une validation depuis l’identité réelle de Dot. Aucun test depuis Dot n’a été effectué pour ce lot.

## Vérifications et limites

115 tests Node réussis. Aperçu sur données fictives dans Edge automatisé à 1920 × 1080, 1440 × 900, 1366 × 768, 1280 × 720 et 800 × 700. Contrôles des cinq onglets, matrice, détail, filtres, accès refusé, absence de données et passage vers les formulaires qualité/tâches simulés. Mise en page également vérifiée à un zoom CSS de 125 %, qui ne remplace pas un test manuel du zoom du navigateur.

La migration a été vérifiée auparavant sur un schéma local minimal avec services simulés. Les tests de SQL hébergé, de débit Brokerlink, des vrais comptes et du parcours complet écoute → formation → contrôle restent à effectuer en recette. Le SDK Deno réel n’a pas pu être vérifié hors ligne. Aucun déploiement de production ni changement de rémunération.

## Questions à Brokerlink

- Existe-t-il une relation stable entre une ouverture comptabilisée, le rendez-vous et le conseiller effectif ?
- Un horodatage de dernière modification ou une pagination de changements permettrait-il de réduire la rotation historique ?
- Les champs de couverture et les délais de saisie attendus sont-ils définis par type de partenaire ?

## Dictionnaire des indicateurs

- Rendez-vous pris (`booked`) — Rendez-vous de la cohorte sélectionnée.
- Échus (`due`) — Date et heure du rendez-vous dépassées, hors annulés et reports sans résultat.
- Honorés (`honored`) — Signé, non signé, réflexion ou non argumenté.
- Présence (`presence`) — Honorés / (honorés + lapins).
- Lapins (`noShow`) — Statut lapin.
- Taux de lapins (`noShowRate`) — Lapins / (honorés + lapins).
- Argumentés (`argumented`) — Les trois statuts effectués avec présentation.
- Argumentation (`argumentation`) — Présentations / honorés éligibles avec contact et argumentation renseignés, hors hors-cible.
- Non signés (`unsigned`) — Rendez-vous échus au statut non signé.
- Signatures déclarées (`signed`) — Statut signé, sans assimilation à une ouverture.
- Transformation sur honorés (`transformation`) — Signatures / honorés avec résultat exploitable, hors réflexion.
- Transformation sur argumentés (`eligibleTransformation`) — Signatures / argumentés éligibles avec résultat exploitable, hors réflexion.
- Hors cible (`offTarget`) — Raison impossible ou motif hors cible, parmi les honorés renseignés.
- Taux hors cible (`offTargetRate`) — Hors cible / honorés ; motifs non renseignés à interpréter avec prudence.
- Taux non argumenté (`notArgumentedRate`) — Non argumentés / honorés.
- Non argumentés (`notArgumented`) — Statut non argumenté parmi les honorés.
- En réflexion (`reflection`) — Statut effectué en réflexion.
- Reportés (`postponed`) — Statut reporté.
- Annulés (`cancelled`) — Statut annulé.
- Débriefs manquants (`missing`) — Échus non annulés et non reportés sans débrief exploitable connu.
- Couverture des débriefs (`coverage`) — Échus avec débrief exploitable / échus éligibles.
