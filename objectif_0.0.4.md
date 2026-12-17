# Objectifs MLC Companion v0.0.4

Statut : développement en cours ; les statuts et preuves sont précisés par objectif. Branche de travail : `dev`. `main` reste figée. Source : `Obsidian_Vault/MLC-Projet-vault perso/mlc-perso/amelioration_ 0.0.4.md` et réponses de l'administrateur du 13 décembre 2026. La présente checklist est évolutive : seul l'administrateur ajoute ou retire un objectif du périmètre.

**Prêt pour la v0.0.4** : toutes les améliorations retenues sont mises en place, sauf modification du périmètre par l'administrateur. Les critères et validations applicables sont à préciser par lot ; une validation locale ne vaut pas validation Pi, et toute action terrain exige un accord distinct. Difficultés et ordre de réalisation ci-dessous sont provisoires ; la difficulté n'est pas la priorité.

## Difficulté faible — estimation initiale

- [x] **S1 — Version affichée** : afficher `v0.0.4` à côté de ServerCOM tout en haut de la page d'accueil. Les versions ServerCOM et Centrale sont distinctes et leur affichage est esthétique ; aucun changement de stratégie Git ou d'alignement automatique n'est demandé. **Validé sur Pi** par l'administrateur : affichage ServerCOM confirmé. Définir séparément la valeur à afficher pour Centrale.
- [x] **S2 — Adresses MAC** : afficher dans Network les adresses MAC des interfaces réseau ; expliciter une valeur indisponible plutôt que l'inventer. **Validé sur Pi** par l'administrateur pour l'affichage ; cas indisponible couvert localement.
- [x] **S3 — Carte Surface Plus** : l'activation Surface Plus fait apparaître la carte correspondante sur l'accueil ; sa désactivation la fait disparaître. **Validé sur Pi** par l'administrateur après correctif `153311b` ; persistance et erreur de sauvegarde contrôlées localement, pas présentées comme rejouées sur Pi.
- [x] **C1 — Événements agent avant connexion** : comprendre pourquoi cette section apparaît avant authentification, identifier les informations exposées et corriger le comportement nécessaire. **QA ciblée conforme localement ; fonctionnement confirmé par l'administrateur sur sa Centrale**. Version déployée et détails du scénario non fournis ; aucune validation Pi n'est déduite.

Preuves : publication de `d7db022` puis correctif `153311b` sur `dev` ; revue indépendante locale `t_cacabbe8`, puis `t_521b079b` pour S3 ; empreinte CSS du Pi conforme au correctif, services actifs et disponibilité HTTP 200 ; recette visuelle rapportée par l'administrateur. La suite générale ServerCOM conserve 42 échecs à instruire, sans preuve comparative complète ; ces éléments ne certifient pas une non-régression globale.

## Difficulté moyenne — estimation initiale

- [x] **S4 — Menu Configuration à onglets** : l'accueil présente un bouton Configuration ouvrant un menu dédié, et non une section de six cartes directement sur l'accueil. Ce menu donne accès par onglets à Réseau, journaux, Display Manager, Agent MLC et réglages de l'accueil ; Sécurité reste accessible depuis ce menu avec son accès par code et ses protections existantes. La première réalisation `c35df13` a été remplacée par `e868716` ; l'administrateur confirme que les modifications lui conviennent en l'état et demande la clôture. Fichiers Manager installés identiques par empreinte ; services actifs et HTTP 200 observés. Détails du parcours et du contrôle de chaque onglet et code non fournis ; QA locale sur serveur de test et authentification sans session, sans prétendre avoir rejoué chaque parcours sur Pi.
- [ ] **S5 — Alignement de sélection** : sélectionner plusieurs éléments de l'Éditeur (logos, boutons, titres) et les aligner horizontalement ou verticalement : haut, bas, centres, gauche et droite selon l'axe.
- [ ] **S6 — Repères de canevas** : depuis l'inspecteur de positionnement, proposer des raccourcis de placement par le centre sur des fractions du canevas, notamment 1/2, 1/3 et 1/4, horizontalement et verticalement ; préciser les autres fractions après étude.
- [ ] **S7 — Live Éditeur** : option activable dans sa configuration pour visualiser les feedbacks Companion dans l'Éditeur. Un clic pendant l'édition ne doit déclencher aucune action.
- [ ] **C2 — État Influx et retours d'information** : inventorier la stack Docker, le fonctionnement de la remontée d'information et son état réel, en distinguant code, configuration documentée et validation effective ; restituer les limites et corriger les écarts nécessaires à l'objectif après analyse.

## Difficulté élevée — estimation initiale

- [ ] **S8 — Popups de confirmation** : configurer dans l'Éditeur une fenêtre au-dessus de l'interface, avec texte et/ou logo, plusieurs choix pouvant chacun déclencher une action Companion différente, et Annuler qui revient sans action. Définir le comportement en multi-kiosk lors de la conception.
- [ ] **S9 — Synchronisation des pages kiosk** : à l'ouverture depuis un autre ordinateur, afficher la page actuellement lue à l'écran ; une navigation depuis l'un des kiosks est répercutée immédiatement sur tous. En cas de conflit, la dernière navigation reçue l'emporte. Gérer initialisation et reconnexion sans boucles et préserver la page d'ouverture quand aucun état courant n'existe.
- [ ] **S10 — Configuration des interfaces réseau** : les interfaces physiques doivent offrir un comportement de configuration cohérent avec le « Réseau local de contrôle ». L'administrateur constate une différence de réaction et suggère d'adapter la méthode réseau WLAN comme le LAN ; identifier les interfaces et la cause dans le code avant de trancher la solution, sans présumer que WLAN est une interface physique filaire. Préserver les rôles et l'accès de secours ; aucune modification réseau terrain sans accord ciblé.
- [ ] **S11 — Heure système** : interface simple proposant synchronisation automatique par défaut, serveur NTP personnalisé et réglage manuel. Réutiliser les mécanismes de l'OS, avec frontière privilégiée minimale et installation intégrée ; pas de sudoers généraliste. Fuseau et application effective à préciser lors de la conception.
- [ ] **S12 — Redémarrage programmé** : configuration d'une heure et d'une périodicité quotidienne, hebdomadaire (jour de semaine) ou mensuelle (numéro du jour du mois), avec redémarrage propre. Examiner d'abord le mécanisme existant et sa validation historique. Le traitement des échéances manquées est remis à plus tard par l'administrateur ; les dates mensuelles inexistantes restent à définir, sans inventer de règle.
- [ ] **S13 — Gestionnaire de projets kiosk** : galerie accessible depuis l'Éditeur et depuis Configuration / gestionnaire kiosk ; prévisualiser avant application ; livrer environ 4 ou 5 modèles de base maximum et permettre à l'utilisateur d'enregistrer ses propres modèles. Toute édition travaille sur une copie et ne peut écraser les modèles de base ; préserver les projets et compatibilités existants.
- [ ] **C3 — Companion Join** : déployer un Companion Centrale dans un conteneur séparé de la même stack Docker Compose. Depuis chaque fiche MLC, configuration accessible par un écrou, lien d'émulateur copiable et nom du module associé ; ouverture et activation à la demande, fermeture à la fermeture de l'interface et après inactivité. Une seule session/installation active à la fois pour cette première version. Vérifier la faisabilité et les mécanismes dans les sources officielles Bitfocus, puis cadrer les échecs, les délais et le nettoyage ; l'administration Centrale reste disponible sans Pi.
- [ ] **C4 — Refonte graphique Centrale** : rapprocher l'interface du serveur Kiloview. À traiter vers la fin ; capture, référence exacte et choix sur l'organisation seront fournis par l'administrateur.

## Reporté / hors périmètre actuel

- **Mise à jour ServerCOM depuis l'interface / fichier firmware / téléchargement** : retirée du périmètre 0.0.4 à la demande de l'administrateur.
- **Boot kiosk lent** : non retenu pour le moment ; l'administrateur indique que le boot est actuellement normal. L'ancien constat est historique, pas une panne actuelle établie.
- **Gestion des redémarrages manqués** : décision reportée, sans exclure la programmation nominale.
- **Versionner Centrale dans Git** : la note source le demandait. Après clarification, l'administrateur indique « pas besoin de modifier git » et demande des versions distinctes à titre esthétique. Le dépôt actuel suit déjà `MLC Centrale/package.json` ; aucune nouvelle structure Git n'est demandée ni déduite. La vérification ne prouve pas à elle seule que tous les fichiers Centrale sont suivis.
- Les propositions de l'ancienne note v0.0.4 ne sont pas automatiquement ajoutées à cette checklist.

## Pilotage, preuves et garde-fous

- [ ] Analyser le code et l'existant avant chaque lot ; compléter critères d'acceptation, dépendances, risques et découpage sans élargir le périmètre.
- [ ] Faire réaliser les lots par les spécialistes, avec revue indépendante proportionnée et preuves des tests ; coordonner sur le tableau natif `haef-global`.
- [ ] Consolider pour chaque lot : planifié, implémenté localement, validé localement, puis validé sur Pi si applicable ; mentionner toute décision et preuve datée.
- [ ] Préparer une validation finale de bout en bout et une décision de version par l'administrateur, après achèvement de tous les objectifs retenus.

Toute action Pi, SSH, transfert, firmware, installation, commande système ou réseau exige un accord explicite distinct et ciblé. Aucun secret dans le dépôt, les notes ou les preuves. Aucun téléchargement de dépendances, `npm install` ou `pip install` après transfert vers le Pi : artefacts complets pré-bundlés. La création de cette checklist ne lance aucun développement ni aucune action terrain.
