#!/usr/bin/env python3
"""Privileged, bounded filesystem helper for Companion Module Manager."""

from __future__ import annotations

import json
import os
import re
import shutil
import stat
import sys
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any

INSTALLED_ROOT = Path("/home/companion/.config/companion-nodejs/modules")
EXTRA_ROOT = Path("/opt/companion-module-dev")
STATE_ROOT = Path("/var/lib/servercom/companion-module-manager")
ALLOWED_ACTIONS = {"list", "import", "export", "quarantine"}
VERSION_SUFFIX = re.compile(r"-(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?)$")
TOKEN_PATTERN = re.compile(r"^[a-f0-9]{32}$")
MODULE_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$")
MAX_ARCHIVE_BYTES = 100 * 1024 * 1024
MAX_EXPANDED_BYTES = 512 * 1024 * 1024
MAX_ARCHIVE_FILES = 20_000


class HelperError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def emit(payload: dict[str, Any], status_code: int = 0) -> None:
    print(json.dumps(payload, ensure_ascii=False, separators=(",", ":")))
    raise SystemExit(status_code)


def is_root() -> bool:
    geteuid = getattr(os, "geteuid", None)
    return geteuid is not None and geteuid() == 0


def resolve_roots() -> tuple[Path, Path]:
    if is_root():
        return INSTALLED_ROOT, EXTRA_ROOT

    if os.environ.get("MLC_MODULECTL_TEST_ROOTS") == "1":
        installed = os.environ.get("MLC_MODULECTL_INSTALLED_ROOT")
        extra = os.environ.get("MLC_MODULECTL_EXTRA_ROOT")
        if not installed or not extra:
            raise HelperError("TEST_ROOTS_INVALID", "Les deux racines de test sont requises")
        return Path(installed), Path(extra)

    raise HelperError("ROOT_REQUIRED", "Ce helper doit être exécuté avec les privilèges root")


def resolve_state_root() -> Path:
    if is_root():
        return STATE_ROOT
    if os.environ.get("MLC_MODULECTL_TEST_ROOTS") == "1":
        state_root = os.environ.get("MLC_MODULECTL_STATE_ROOT")
        if not state_root:
            raise HelperError("TEST_ROOTS_INVALID", "La racine d’état de test est requise")
        return Path(state_root)
    raise HelperError("ROOT_REQUIRED", "Ce helper doit être exécuté avec les privilèges root")


def read_payload() -> dict[str, Any]:
    raw = sys.stdin.buffer.read(65_537)
    if len(raw) > 65_536:
        raise HelperError("PAYLOAD_TOO_LARGE", "Payload trop volumineux")
    if not raw:
        return {}
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise HelperError("PAYLOAD_INVALID", "Payload JSON invalide") from error
    if not isinstance(payload, dict):
        raise HelperError("PAYLOAD_INVALID", "Le payload doit être un objet JSON")
    return payload


def owner_name(stat_result: os.stat_result) -> tuple[str, str]:
    try:
        import grp
        import pwd

        return pwd.getpwuid(stat_result.st_uid).pw_name, grp.getgrgid(stat_result.st_gid).gr_name
    except (ImportError, KeyError):
        return str(stat_result.st_uid), str(stat_result.st_gid)


def companion_ids() -> tuple[int, int] | None:
    if not is_root():
        return None
    try:
        import grp
        import pwd

        return pwd.getpwnam("companion").pw_uid, grp.getgrnam("companion").gr_gid
    except KeyError as error:
        raise HelperError("COMPANION_USER_MISSING", "Utilisateur ou groupe companion introuvable") from error


def chown_tree(root: Path) -> None:
    ids = companion_ids()
    if ids is None:
        return
    uid, gid = ids
    os.chown(root, uid, gid, follow_symlinks=False)
    for current, directories, files in os.walk(root, followlinks=False):
        current_path = Path(current)
        for name in directories + files:
            target = current_path / name
            if not target.is_symlink():
                os.chown(target, uid, gid, follow_symlinks=False)


def directory_size(root: Path) -> int:
    total = 0
    for current, directories, files in os.walk(root, followlinks=False):
        current_path = Path(current)
        directories[:] = [name for name in directories if not (current_path / name).is_symlink()]
        for name in files:
            candidate = current_path / name
            try:
                if not candidate.is_symlink():
                    total += candidate.stat().st_size
            except OSError:
                continue
    return total


def read_package_metadata(module_root: Path) -> dict[str, Any]:
    package_path = module_root / "package.json"
    if not package_path.is_file() or package_path.is_symlink():
        return {}
    try:
        payload = json.loads(package_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return {}
    if not isinstance(payload, dict):
        return {}
    return {
        "name": payload.get("name") if isinstance(payload.get("name"), str) else None,
        "version": payload.get("version") if isinstance(payload.get("version"), str) else None,
        "description": payload.get("description") if isinstance(payload.get("description"), str) else None,
    }


def infer_version(folder_name: str) -> str | None:
    match = VERSION_SUFFIX.search(folder_name)
    return match.group(1) if match else None


def scan_module(module_root: Path, source: str) -> dict[str, Any]:
    stat_result = module_root.stat()
    owner, group = owner_name(stat_result)
    metadata = read_package_metadata(module_root)
    entrypoint = next((name for name in ("main.js", "index.js") if (module_root / name).is_file()), None)
    has_companion = (module_root / "companion").is_dir()
    valid = bool(entrypoint and has_companion)

    return {
        "id": module_root.name,
        "folderName": module_root.name,
        "displayName": metadata.get("name") or module_root.name,
        "version": metadata.get("version") or infer_version(module_root.name),
        "description": metadata.get("description"),
        "source": source,
        "mutable": source == "installed",
        "path": str(module_root),
        "modifiedAt": datetime.fromtimestamp(stat_result.st_mtime, tz=timezone.utc).isoformat(),
        "sizeBytes": directory_size(module_root),
        "owner": owner,
        "group": group,
        "entrypoint": entrypoint,
        "hasCompanionDirectory": has_companion,
        "hasPackageJson": (module_root / "package.json").is_file(),
        "status": "valid" if valid else "incomplete",
        "actions": {"export": source == "installed", "quarantine": source == "installed"},
    }


def scan_root(root: Path, source: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    root_status = {"source": source, "path": str(root), "exists": root.is_dir(), "mutable": source == "installed"}
    if not root.is_dir():
        return root_status, []
    try:
        candidates = sorted(root.iterdir(), key=lambda item: item.name.casefold())
    except PermissionError as error:
        raise HelperError("MODULE_ROOT_UNAVAILABLE", f"Accès refusé à {root}") from error
    except OSError as error:
        raise HelperError("MODULE_ROOT_UNAVAILABLE", f"Lecture impossible de {root}") from error

    modules = []
    for candidate in candidates:
        try:
            if candidate.is_symlink() or not candidate.is_dir():
                continue
            modules.append(scan_module(candidate, source))
        except OSError:
            continue
    return root_status, modules


def list_modules() -> dict[str, Any]:
    installed_root, extra_root = resolve_roots()
    installed_status, installed_modules = scan_root(installed_root, "installed")
    extra_status, extra_modules = scan_root(extra_root, "extra")
    modules = sorted(installed_modules + extra_modules, key=lambda module: module["id"].casefold())
    return {
        "ok": True,
        "action": "list",
        "roots": [installed_status, extra_status],
        "modules": modules,
        "summary": {
            "total": len(modules),
            "installed": len(installed_modules),
            "extra": len(extra_modules),
            "valid": sum(module["status"] == "valid" for module in modules),
            "incomplete": sum(module["status"] != "valid" for module in modules),
        },
    }


def safe_archive_member(info: zipfile.ZipInfo) -> PurePosixPath:
    normalized = info.filename.replace("\\", "/")
    path = PurePosixPath(normalized)
    if not normalized or path.is_absolute() or ".." in path.parts:
        raise HelperError("ARCHIVE_UNSAFE", "L’archive contient un chemin non autorisé")
    unix_mode = info.external_attr >> 16
    if stat.S_ISLNK(unix_mode):
        raise HelperError("ARCHIVE_UNSAFE", "Les liens symboliques sont interdits")
    return path


def extract_archive(archive: Path, work_root: Path) -> Path:
    if not archive.is_file() or archive.is_symlink():
        raise HelperError("UPLOAD_NOT_FOUND", "Archive temporaire introuvable")
    if archive.stat().st_size > MAX_ARCHIVE_BYTES:
        raise HelperError("ARCHIVE_TOO_LARGE", "Archive supérieure à 100 Mo")

    try:
        with zipfile.ZipFile(archive) as zip_file:
            infos = zip_file.infolist()
            if not infos or len(infos) > MAX_ARCHIVE_FILES:
                raise HelperError("ARCHIVE_INVALID", "Nombre de fichiers invalide")
            if sum(info.file_size for info in infos) > MAX_EXPANDED_BYTES:
                raise HelperError("ARCHIVE_TOO_LARGE", "Archive décompressée supérieure à 512 Mo")

            members = [(info, safe_archive_member(info)) for info in infos]
            top_levels = {path.parts[0] for _info, path in members if path.parts}
            if len(top_levels) != 1:
                raise HelperError("ARCHIVE_LAYOUT_INVALID", "L’archive doit contenir un seul dossier module")
            module_id = next(iter(top_levels))
            if not MODULE_ID_PATTERN.fullmatch(module_id):
                raise HelperError("MODULE_ID_INVALID", "Nom de dossier module invalide")

            for info, relative in members:
                destination = work_root.joinpath(*relative.parts)
                if info.is_dir():
                    destination.mkdir(parents=True, exist_ok=True)
                    destination.chmod(0o755)
                    continue
                destination.parent.mkdir(parents=True, exist_ok=True)
                with zip_file.open(info) as source, destination.open("wb") as target:
                    shutil.copyfileobj(source, target)
                executable = bool((info.external_attr >> 16) & 0o111)
                destination.chmod(0o755 if executable else 0o644)
    except zipfile.BadZipFile as error:
        raise HelperError("ARCHIVE_INVALID", "Archive ZIP invalide") from error

    return work_root / module_id


def import_module(payload: dict[str, Any]) -> dict[str, Any]:
    token = payload.get("token")
    if not isinstance(token, str) or not TOKEN_PATTERN.fullmatch(token):
        raise HelperError("TOKEN_INVALID", "Jeton d’import invalide")

    installed_root, _extra_root = resolve_roots()
    state_root = resolve_state_root()
    archive = state_root / "uploads" / f"{token}.zip"
    work_root = state_root / "work" / token
    work_root.mkdir(parents=True, exist_ok=False)

    try:
        extracted_root = extract_archive(archive, work_root)
        module_id = extracted_root.name
        destination = installed_root / module_id
        if destination.exists() or destination.is_symlink():
            raise HelperError("MODULE_EXISTS", f"Le module {module_id} existe déjà")
        if not (extracted_root / "companion").is_dir() or not any(
            (extracted_root / entrypoint).is_file() for entrypoint in ("main.js", "index.js")
        ):
            raise HelperError("MODULE_INVALID", "Le dossier ne contient pas un module Companion valide")
        installed_root.mkdir(parents=True, exist_ok=True)
        shutil.move(str(extracted_root), str(destination))
        chown_tree(destination)
        return {
            "ok": True,
            "action": "import",
            "module": scan_module(destination, "installed"),
            "restartRequired": True,
        }
    finally:
        archive.unlink(missing_ok=True)
        shutil.rmtree(work_root, ignore_errors=True)


def make_export_readable(archive: Path) -> None:
    archive.chmod(0o640)
    if not is_root():
        return
    try:
        import grp

        servercom_gid = grp.getgrnam("servercom").gr_gid
    except KeyError as error:
        raise HelperError("SERVERCOM_GROUP_MISSING", "Groupe servercom introuvable") from error
    os.chown(archive, 0, servercom_gid, follow_symlinks=False)


def export_module(payload: dict[str, Any]) -> dict[str, Any]:
    module_id = payload.get("moduleId")
    if not isinstance(module_id, str) or not MODULE_ID_PATTERN.fullmatch(module_id):
        raise HelperError("MODULE_ID_INVALID", "Identifiant de module invalide")

    installed_root, _extra_root = resolve_roots()
    state_root = resolve_state_root()
    source = installed_root / module_id
    if source.is_symlink() or not source.is_dir():
        raise HelperError("MODULE_NOT_FOUND", "Module installé introuvable")

    export_root = state_root / "exports"
    export_root.mkdir(parents=True, exist_ok=True)
    token = uuid.uuid4().hex
    archive = export_root / f"{token}.zip"
    try:
        with zipfile.ZipFile(archive, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zip_file:
            for candidate in sorted(source.rglob("*"), key=lambda item: str(item).casefold()):
                if candidate.is_symlink():
                    raise HelperError("MODULE_EXPORT_UNSAFE", "Le module contient un lien symbolique")
                relative = candidate.relative_to(source)
                archive_name = (PurePosixPath(module_id) / PurePosixPath(*relative.parts)).as_posix()
                if candidate.is_dir():
                    info = zipfile.ZipInfo(f"{archive_name}/")
                    info.external_attr = (stat.S_IFDIR | 0o755) << 16
                    zip_file.writestr(info, b"")
                elif candidate.is_file():
                    zip_file.write(candidate, archive_name)
        make_export_readable(archive)
        return {
            "ok": True,
            "action": "export",
            "moduleId": module_id,
            "downloadToken": token,
            "filename": f"{module_id}.zip",
            "sizeBytes": archive.stat().st_size,
            "contentType": "application/zip",
            "restartRequired": False,
        }
    except Exception:
        archive.unlink(missing_ok=True)
        raise


def quarantine_module(payload: dict[str, Any]) -> dict[str, Any]:
    module_id = payload.get("moduleId")
    if not isinstance(module_id, str) or not MODULE_ID_PATTERN.fullmatch(module_id):
        raise HelperError("MODULE_ID_INVALID", "Identifiant de module invalide")

    installed_root, _extra_root = resolve_roots()
    state_root = resolve_state_root()
    source = installed_root / module_id
    if source.is_symlink() or not source.is_dir():
        raise HelperError("MODULE_NOT_FOUND", "Module installé introuvable")

    quarantine_root = state_root / "quarantine"
    quarantine_root.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    destination = quarantine_root / f"{module_id}.{timestamp}.{uuid.uuid4().hex[:8]}"
    shutil.move(str(source), str(destination))
    return {
        "ok": True,
        "action": "quarantine",
        "moduleId": module_id,
        "quarantinePath": str(destination),
        "restartRequired": True,
    }


def main() -> None:
    action = sys.argv[1] if len(sys.argv) > 1 else ""
    if action not in ALLOWED_ACTIONS or len(sys.argv) != 2:
        raise HelperError("ACTION_FORBIDDEN", "Action non autorisée")
    if action == "list":
        emit(list_modules())
    payload = read_payload()
    if action == "import":
        emit(import_module(payload))
    if action == "export":
        emit(export_module(payload))
    emit(quarantine_module(payload))


if __name__ == "__main__":
    try:
        main()
    except HelperError as error:
        emit({"ok": False, "error": {"code": error.code, "message": str(error)}}, 1)
    except Exception:
        emit({"ok": False, "error": {"code": "INTERNAL_ERROR", "message": "Erreur interne du helper de modules"}}, 1)
