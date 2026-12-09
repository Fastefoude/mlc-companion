# MLC Centrale

Socle local du futur central de gestion de parc MLC Companion.

## Périmètre du premier lot

- Node.js 22, modules ESM ; dépendances production `pg@8.16.3`, `@peculiar/x509@3.1.0` et `reflect-metadata@0.2.2` verrouillées dans le package-lock ;
- configuration refusant toute base PostgreSQL distante : boucle locale en développement ou service Docker interne `postgres` uniquement lorsque `MLC_DEPLOYMENT_TARGET=docker-debian` ;
- endpoint HTTP injectable `GET /healthz` ;
- migration SQL initiale pour les appareils, artefacts, opérations, événements, campagnes et audit ;
- cible PostgreSQL : conteneur Docker Compose local sous Docker Desktop Windows 11, portable ultérieurement vers Debian ;
- aucune action Pi, aucun agent, aucun déploiement Companion ou ServerCOM.

## Développement local Windows 11 avec Docker Desktop

Le développement se fait sur **Windows 11**. Docker Desktop fournit localement le moteur Linux nécessaire à PostgreSQL : aucune machine Debian, aucun Pi et aucun accès SSH ne sont nécessaires pour ce jalon.

```bash
npm run check
npm test
```

PostgreSQL est exécutée localement par Docker Compose. Le conteneur `mlc-centrale-postgres-1`, le volume `mlc-centrale_mlc_central_postgres_data` et le réseau Docker restent locaux au PC de développement. Le port est publié uniquement sur `127.0.0.1:5432`.

L’application utilise le pilote `pg@8.16.3`. `npm start` lance le serveur HTTP local sur `127.0.0.1:8780` lorsque `MLC_DATABASE_URL`, `MLC_OPERATOR_CREDENTIALS_FILE` et `MLC_ARTIFACT_STORAGE_ROOT` sont définis hors dépôt. `MLC_ARTIFACT_STORAGE_ROOT` désigne exclusivement le répertoire local du stockage immuable SHA-256 ; il ne doit pas être un dépôt de code ni un chemin synchronisé à des secrets.

## Emplacement de l'agent mlc-agent

Depuis le 2026-12-09, `mlc-agent` vit dans l'artefact ServerCOM :
**`ServerCOM/mlc-agent` est la source de vérité unique** (l'agent fait partie
intégrante du fonctionnement du programme et il est installé par
`ServerCOM/installateur/install-mlc-agent.sh`).

La copie `MLC Centrale/mlc-agent` n'est plus la source : ne la modifier pas.
Sa suppression attend l'accord explicite de l'administrateur. Tant qu'elle
existe, `ServerCOM/test/mlc-agent-vendor-sync.test.js` vérifie qu'elle reste
identique à `ServerCOM/mlc-agent`. Le smoke d'enrôlement de ce dépôt importe
déjà l'agent depuis `ServerCOM/mlc-agent`.

## Authentification opérateur locale et audit

Le fichier externe désigné par `MLC_OPERATOR_CREDENTIALS_FILE` contient uniquement l’identifiant et un hash `scrypt` salé ; aucun mot de passe en clair ne doit être placé dans le dépôt, le vault ou une variable de commande conservée. L’initialisation lit le mot de passe depuis `stdin` :

```bash
npm run auth:initialize -- <identifiant-operateur>
```

Le serveur expose uniquement en loopback :

- `POST /api/operator/session` : ouvre une session administrateur après vérification des credentials ;
- `GET /api/operator/session` : lit la session ;
- `DELETE /api/operator/session` : invalide la session.

Les sessions sont stockées seulement en mémoire sous forme de hash de jeton, expirent après une heure et sont invalidées lors du redémarrage du processus. Le cookie est `HttpOnly`, `SameSite=Strict` et sans cache. Les connexions et déconnexions sont inscrites dans `audit_log` sans mot de passe ni jeton. Le rôle unique actuel est `administrator` : les rôles lecture/opérateur restent à définir avant toute interface de gestion ou exposition réseau.

## Opérations persistantes initiales

`src/operation-repository.mjs` constitue la première verticale locale du moteur d’opérations. Il crée l’opération `queued` et son événement append-only dans une transaction ; une même `idempotencyKey` relit l’opération existante et une seconde opération active pour le même appareil est refusée par l’index PostgreSQL. La réclamation utilise `FOR UPDATE SKIP LOCKED`, écrit une lease bornée et incrémente la tentative. Les transitions respectent la machine d’état prévue (`queued` → `claimed` → phases → état terminal), exigent une lease active et ajoutent un événement séquencé. Les états terminaux suppriment la lease.

Cette verticale est exposée en loopback par `POST /api/operations` pour créer une opération, `POST /api/agent/v1/poll` pour réclamer transactionnellement une tâche du seul appareil authentifié, le renouvellement agent borné de lease, `POST /api/operations/<operationId>/resume` pour reprendre explicitement une opération expirée et `GET /api/agent/v1/operations/<operationId>/artifact` pour obtenir un binaire déjà associé à l’opération réclamée. La création et la reprise exigent une session `administrator`, une en-tête `Idempotency-Key` et un audit PostgreSQL. La reprise n’accepte que la décision exacte `confirmed-safe-to-retry` avec une preuve structurée `{ observedAt, source, summary }` ; elle crée une nouvelle opération `queued` liée à la source par `resumed_from_operation_id`, sans modifier ni rediffuser l’opération expirée. Le poll utilise `FOR UPDATE SKIP LOCKED`, expire transactionnellement les leases échues avant d’attribuer une tâche et ne transmet aucun secret, script, commande shell ou URL signée.

Les migrations sont suivies dans `schema_migrations` et exécutées transactionnellement :

```bash
npm run db:migrate
```

Pour la base locale créée avant l’arrivée de ce suivi, `npm run db:baseline-initial-schema` a contrôlé les sept relations attendues puis enregistré uniquement `001_initial_schema.sql`. Cette commande de baseline ne doit pas être utilisée pour une base neuve.

## Distribution contrôlée d’artefacts

Le stockage local reste immuable et adressé SHA-256 :

- `src/artifact-store.mjs` copie un fichier source dans un stockage adressé par son SHA-256 ; la copie temporaire est hachée puis publiée sans écrasement ; un contenu identique est dédupliqué et tout contenu déjà présent est recontrôlé ;
- `src/artifact-repository.mjs` persiste dans PostgreSQL le type, la version, le hash, la taille, la provenance, l’état de validation et la clé de stockage ; les tailles `BIGINT` PostgreSQL sont normalisées et bornées avant usage local ;
- `GET /api/agent/v1/operations/<operationId>/artifact` n’est accessible qu’au device authentifié qui détient encore la lease active de cette opération ; l’opération doit référencer un artefact dont `validation_state = 'validated'` ;
- l’autorisation transactionnelle verrouille l’opération et inscrit `operation.artifact.download.authorized` avec `{ artifactId, sha256 }` expurgé ;
- avant diffusion, le store recalcule la taille et le SHA-256 du fichier immuable. Toute divergence, absence de fichier, lease expirée, appareil différent ou artefact non validé est refusé ;
- la réponse est un flux binaire `application/octet-stream`, avec `Content-Length`, `X-MLC-Artifact-SHA256`, `ETag`, `Cache-Control: no-store` et sans URL de stockage.

Cette route ne lance aucun adaptateur et ne transmet aucune commande. L’import opérateur authentifié, la validation métier par adaptateur, la rétention, la suppression des artefacts non référencés, mTLS et la recette Pi restent hors périmètre.

## Frontière d’identité agent provisoire

La migration `002_device_credentials.sql` ajoute une frontière locale explicite entre le central et les futurs agents :

- `device_credentials` ne conserve que le SHA-256 d’un secret aléatoire de 32 octets encodé Base64url ; le secret brut n’est retourné qu’au moment de son émission et n’est ni enregistré ni journalisé ;
- l’émission ou la rotation est refusée si l’appareil n’est pas `enrolled` ou s’il est révoqué ; une nouvelle émission remplace le hash précédent ;
- l’authentification exige `X-MLC-Device-Id` et `Authorization: Bearer <secret>` ; elle refuse un appareil, un credential ou un format révoqué/invalide, puis met à jour `last_seen_at` ;
- `GET /api/agent/v1/identity` est un endpoint loopback de vérification de contrat. Il n’émet aucune session, ne renvoie aucun secret ni identifiant interne et ne distribue aucune tâche ;
- la révocation invalide immédiatement le secret conservé, sans supprimer l’appareil ni son historique.

Le Bearer token reste une frontière provisoire et strictement loopback. La décision d’enrôlement est actée : invitation unique hashée, CSR Ed25519 locale et certificat X.509 client mTLS. Le spike local de la tranche 0 produit et vérifie une CSR/certificat Ed25519 ; l’enrôlement, la migration et les endpoints mTLS restent à implémenter avant toute exposition réseau ou recette Pi.

## Poll agent, sélection transactionnelle et cycle de lease local

`POST /api/agent/v1/poll` réutilise strictement la même frontière d’identité. Après une identité valide, il accepte un objet JSON vide ou `{ "waitMs": entier }`, enregistre d’abord son attente locale puis tente immédiatement de réclamer une opération `queued` pour le seul appareil authentifié. Si aucune opération n’est disponible, il attend au plus **25 000 ms**. Une création d’opération réellement nouvelle réveille activement les seuls polls en attente pour cet appareil ; une reprise idempotente ne déclenche pas de réveil. Une seconde tentative transactionnelle est effectuée après l’attente ; l’absence persistante de tâche répond `204 No Content`. Le paramètre optionnel permet une attente plus courte, strictement bornée entre `0` et `25 000` ms. Une déconnexion client annule l’attente locale.

La réclamation appelle le repository PostgreSQL, qui utilise `FOR UPDATE SKIP LOCKED`, passe l’opération à `claimed`, fixe une lease initiale explicite de **30 s**, incrémente la tentative et ajoute l’événement append-only `operation.claimed` dans la même transaction. Une tâche réclamée répond `200` avec le contrat minimal `{ operationId, lease: { expiresAt }, adapter, action }`. La réponse ne contient ni secret, ni commande, ni URL de téléchargement. Lorsqu’une opération réclamée référence un artefact, l’agent utilise son `operationId` sur `GET /api/agent/v1/operations/<operationId>/artifact` ; le central ne diffuse le flux que si le même appareil possède toujours la lease active et si l’artefact est `validated`.

L’agent propriétaire renouvelle explicitement une lease via `POST /api/agent/v1/operations/<operationId>/lease`, avec corps JSON vide, `X-MLC-Device-Id` et Bearer. Le central fixe lui-même la nouvelle échéance à 30 s : il ne reçoit aucune durée de l’agent. Le renouvellement exige en une seule requête SQL l’identifiant de l’opération, le `device_id`, le propriétaire de lease, un état non terminal et une échéance encore future ; sinon il répond `409 { "error": "lease_invalide_ou_expiree" }` sans révéler l’opération. Chaque succès ajoute `operation.lease.renewed`.

Avant un claim de poll, le repository clôture transactionnellement les leases déjà échues avec `FOR UPDATE SKIP LOCKED`, passe l’opération à `expired`, efface propriétaire/échéance, fixe la fin et ajoute `operation.lease.expired`. La migration `003_operation_lease_expiry_index.sql` ajoute l’index partiel correspondant. Cette expiration ne rediffuse pas automatiquement l’opération : une reprise doit rester une décision explicite fondée sur l’état réel de l’agent et l’idempotence de l’adaptateur.

Le `lease-expiry-worker` exécute le balayage indépendamment de tout poll : passage immédiat au démarrage, puis planification séquentielle sans chevauchement toutes les **5 s** par défaut. `MLC_LEASE_EXPIRY_WORKER_INTERVAL_MS` permet une configuration entière bornée entre **1 000** et **60 000 ms**. Le worker est démarré après l’écoute HTTP et arrêté proprement lors de `SIGINT` ou `SIGTERM`. Les erreurs de passage sont journalisées et le cycle suivant reste planifié.

Le réveil actif est un registre mémoire local au processus Node : il n’est pas une source de vérité, ne transporte aucun état critique et ne réveille pas un éventuel second processus. PostgreSQL reste l’unique source de vérité et le claim final reste transactionnel. Une reprise est désormais possible uniquement par autorisation explicite d’un administrateur, décision fixe et preuve structurée ; elle persiste une nouvelle opération liée à la source expirée, les événements `operation.resume.authorized` et `operation.queued`, ainsi que l’audit `operation.resume`. La distribution contrôlée est validée localement ; les lectures/annulations opérateur restent hors périmètre.

L’agent peut publier un événement borné par `POST /api/agent/v1/operations/<operationId>/events`. Le contrat exige exactement `phase`, `percent`, `code`, `message` et `observedVersion` ; une lease active appartenant à l’appareil authentifié est requise. Le central persiste alors `operation.agent.reported` de manière append-only et répond `202`; toute lease invalide ou expirée répond `409`.

## Smoke PostgreSQL réel du cycle agent

`npm run smoke:agent-operation-cycle` s’exécute uniquement contre une base PostgreSQL temporaire fournie par `MLC_SMOKE_DATABASE_URL`. Il applique les migrations, crée un appareil enrôlé et son credential éphémère, importe un binaire temporaire dans un stockage SHA-256 temporaire et l’enregistre comme `validated`. Il vérifie par HTTP et PostgreSQL réel : deux polls concurrents (`200` + `204`), une seule tâche typée réclamée, le téléchargement binaire contrôlé avec taille/hash, l’événement d’autorisation, un événement agent, un renouvellement, l’expiration **par worker sans second poll**, puis la reprise opérateur explicite (`201`) et le claim de la nouvelle opération. Il contrôle le lien `resumed_from_operation_id`, les événements append-only source/nouvelle opération et l’audit `operation.resume`. La base temporaire et le stockage temporaire doivent être supprimés par le lanceur externe ou le script ; aucun adaptateur n’est lancé.

## Smoke PostgreSQL jetable du renouvellement de certificat

`npm run smoke:certificate-renewal` exige `MLC_SMOKE_ADMIN_DATABASE_URL`, une URL d’administration PostgreSQL locale fournie uniquement à l’exécution. Le script crée un nom de base aléatoire `mlc_renewal_smoke_*`, applique toutes les migrations, puis vérifie contre PostgreSQL réel : verrouillage/résolution d’un appareil `enrolled` et de son certificat actif, signature simulée sans matière cryptographique durable, révocation liée de l’ancien, insertion du nouveau, audit expurgé et métadonnées publiques retournées. Il vérifie également l’échec de signature : aucun nouveau certificat, aucune révocation et aucun audit ne persistent.

Le script termine les connexions de la base jetable, la supprime et contrôle son absence. Il ne doit jamais recevoir, afficher ou conserver un mot de passe dans le dépôt, le vault ou l’historique du shell. Cette recette reste strictement locale Docker/loopback et ne constitue ni une exposition réseau ni une validation Pi.

## Smoke HTTPS/mTLS jetable du renouvellement complet

`npm run smoke:https-certificate-renewal` exige la même variable d’exécution `MLC_SMOKE_ADMIN_DATABASE_URL`. Il crée une base `mlc_https_renewal_smoke_*`, des fichiers cryptographiques Ed25519 et un stockage applicatif temporaires hors dépôt, applique toutes les migrations puis démarre l’application HTTPS/mTLS réelle exclusivement sur `127.0.0.1` et un port éphémère. Il vérifie : une requête HTTPS authentifiée par le certificat actif obtient le renouvellement `201`, le remplacement PostgreSQL est atomique et audité sans CSR/PEM, l’ancien certificat est ensuite refusé par `GET /api/agent/v1/mtls/identity` (`401`) et le nouveau certificat est accepté (`200`). Le smoke crée alors une session administrateur uniquement en mémoire, appelle réellement `POST /api/devices/<deviceId>/enrollment-revocations` (`204`), contrôle en PostgreSQL l’appareil révoqué, le certificat renouvelé révoqué avec son motif et l’audit expurgé `device.enrollment.revoked`, puis confirme que ce certificat est à son tour refusé par l’authentification mTLS (`401`). La base, le listener et toutes les fixtures sont nettoyés dans `finally`; la base supprimée est ensuite contrôlée par le lanceur.

## Compatibilité future Debian

Le fichier [`deploy/docker/compose.yaml`](deploy/docker/compose.yaml) est compatible avec une future cible Debian dotée de Docker Engine et Docker Compose. Cette compatibilité est un objectif de portabilité : elle ne suppose ni machine Debian, ni déploiement, ni Pi pendant le développement Windows.

Garanties du fichier Compose :

- image épinglée `postgres:18.7-bookworm` ;
- volume persistant `mlc_central_postgres_data` ;
- secret PostgreSQL fourni par fichier hors dépôt ;
- publication limitée à `127.0.0.1:5432` sur l’hôte Debian ;
- health check `pg_isready` ;
- aucun port PostgreSQL exposé au LAN.

Consulter [`deploy/docker/README.md`](deploy/docker/README.md) pour le démarrage local avec Docker Desktop et la portabilité Debian. Le 26 novembre 2026, le conteneur PostgreSQL a été démarré et vérifié localement sous Windows 11 ; la migration `001_initial_schema.sql` a été appliquée sur une base Docker locale vide.

Ne jamais écrire un mot de passe PostgreSQL dans ce dépôt, dans le vault ou dans une commande conservée dans l’historique du shell.

## Limites connues

- PostgreSQL Docker est démarrée et la migration initiale est validée localement sous Docker Desktop Windows 11 ;
- le pilote PostgreSQL Node, les migrations suivies, l’authentification opérateur, les opérations initiales et la première tranche d’artefacts sont validés localement ;
- la compatibilité Linux Debian reste à exercer ultérieurement avec le même Compose, sans que cela bloque le développement Windows ;
- aucune sauvegarde distincte du volume Docker local n’est prévue à ce stade.

