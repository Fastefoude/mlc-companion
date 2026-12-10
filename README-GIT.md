# Dépôt Git « Projet MLC Companion »

Document préparé par le chantier 1 (2026-12-09). Il décrit la structure du
dépôt, les conventions de commit et la procédure de connexion du remote, qui
reste **à la charge de l'administrateur**.

**Visibilité** : le dépôt est **public** depuis le 2026-12-10 (décision
administrateur). Le clonage en lecture ne requiert aucune authentification ;
l'authentification (clé SSH ou token) ne sert qu'aux `push`. Le périmètre
versionné et les exclusions du `.gitignore` (secrets, vault) sont inchangés et
l'historique a été audité avant bascule : aucun secret commité.

## 1. Structure

Un seul dépôt racine, ici :

```
D:\HermesWS\Projet MLC Companion\.git
```

Arbres versionnés :

| Chemin           | Contenu                                                        |
| ---------------- | -------------------------------------------------------------- |
| `MLC Centrale/`  | cœur Central (PostgreSQL, mTLS, API admin)                       |
| `ServerCOM/`     | runtime local ServerCOM **et** artefact de déploiement complet   |
| `ServerCOM/mlc-agent/` | agent MLC — **source de vérité unique** de l'agent         |

Hors dépôt (voir `.gitignore`) : `Obsidian_Vault/`, `ServerCOM_old/`,
`companiondevmodule/`, les autres dossiers du workspace, les `node_modules/`
de développement, les caches et les secrets (`dev.env`, `MLC Centrale/...json`).

Seule exception de dépendances : `ServerCOM/mlc-agent/node_modules/` est
versionné (2,5 Mo, 5 paquets) parce qu'il fait partie de l'artefact transféré
sur le Pi, où aucun `npm install` n'est possible.

## 2. Statut de `mlc-agent`

Depuis le 2026-12-09, `ServerCOM/mlc-agent` est la **source de vérité unique**
de l'agent : l'agent est livré dans l'artefact ServerCOM et installé par
`ServerCOM/installateur/install-mlc-agent.sh`.

La copie `MLC Centrale/mlc-agent` est un **héritage** : elle ne doit plus être
modifiée. Sa suppression (ou sa transformation en simple pointeur) est une
action destructive qui attend l'accord explicite de l'administrateur. Tant
qu'elle existe, `ServerCOM/test/mlc-agent-vendor-sync.test.js` vérifie qu'elle
reste identique à `ServerCOM/mlc-agent` (aucune édition parallèle possible).

## 3. Conventions de commit

Simples, en français, une ligne :

- forme : `Domaine : action courte à l'impératif` ;
- domaines utilisés : `Agent`, `ServerCOM`, `Centrale`, `Installateur`, `Dépôt`, `Docs` ;
- exemples :
  - `Agent : source de vérité déplacée dans ServerCOM/mlc-agent`
  - `Installateur : chemins du manifeste pré-bundlé vérifiés`
  - `Centrale : smoke d'enrôlement lit l'agent via ServerCOM`
- pas de cérémonie : pas de signature obligatoire, pas de trailer, pas de
  branche par tâche tant que le dépôt n'est pas publié ;
- un commit = un changement cohérent, tests non-socket verts avant commit.

## 4. Connexion du remote (à faire par l'administrateur)

Aucun remote n'est créé par ce chantier. Procédure prévue :

```sh
cd "D:/HermesWS/Projet MLC Companion"
git remote add origin <url-du-dépôt>
git push -u origin main
```

Authentification : clé SSH dédiée ou jeton d'accès personnel selon la forge
(GitHub, GitLab ou auto-hébergé). Ne jamais stocker de jeton dans le dépôt ni
dans `.git/config` en clair ; utiliser `git credential-manager` ou une clé SSH
protégée par phrase secrète.

Avant le premier `push`, vérifier une dernière fois la liste des fichiers
suivis :

```sh
git ls-files | grep -Ei 'dev\.env|\.pem$|\.key$|\.\.\.json$'
```

Cette commande doit ne rien retourner.
