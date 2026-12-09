# PostgreSQL Docker — développement Windows 11 et compatibilité Debian

Ce dossier décrit l’instance PostgreSQL locale de MLC Centrale : elle fonctionne sous Docker Desktop sur Windows 11 pendant le développement et reste portable vers Docker Engine/Compose sous Debian ultérieurement.

## Développement actuel sous Windows 11

- Docker Desktop fournit le moteur Linux local ; aucune machine Debian et aucun Pi ne sont impliqués ;
- PostgreSQL est publiée seulement sur `127.0.0.1:5432` du PC Windows ;
- le volume Docker est persistant localement, mais il n’existe aucune sauvegarde distincte à ce stade ;
- le fichier de secret est hors dépôt, sous `%LOCALAPPDATA%\MLC Centrale\secrets\postgres_password` ;
- le 26 novembre 2026, le conteneur PostgreSQL a atteint l’état `healthy` et la migration `001_initial_schema.sql` a été appliquée à la base Docker locale vide.

## Redémarrage local

Depuis la racine du dépôt, fournir le chemin du secret local puis démarrer ou vérifier PostgreSQL :

```bash
export MLC_POSTGRES_PASSWORD_FILE='C:/Users/<utilisateur>/AppData/Local/MLC Centrale/secrets/postgres_password'
docker compose -f deploy/docker/compose.yaml up -d postgres
docker compose -f deploy/docker/compose.yaml ps
```

Ne jamais afficher ni copier le contenu du secret.

## Compatibilité Debian ultérieure

Le même Compose pourra être utilisé sur Debian avec un chemin de secret adapté. Cette portabilité est un travail futur et ne bloque pas le développement local Windows.
