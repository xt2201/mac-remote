"""Whitelist-only shortcut loader, atomic CRUD store, and executor (shell=False)."""

from __future__ import annotations

import json
import logging
import os
import re
import subprocess
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from daemon.input_ctrl import InputController

logger = logging.getLogger("macremote.shortcuts")

VALID_TYPES = frozenset({"app", "shortcut", "hotkey", "media_key", "command"})
GUI_WRITABLE_TYPES = frozenset({"app", "shortcut", "hotkey", "media_key"})
_ID_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")


@dataclass(frozen=True)
class ShortcutEntry:
    id: str
    label: str
    icon: str
    group: str
    type: str
    target: str = ""
    key: str = ""
    mods: tuple[str, ...] = ()
    argv: tuple[str, ...] = ()
    pinned: bool = False
    order: int = 0

    def public_dict(self, *, include_argv: bool = False) -> dict[str, Any]:
        out: dict[str, Any] = {
            "id": self.id,
            "label": self.label,
            "icon": self.icon,
            "group": self.group,
            "pinned": self.pinned,
            "order": self.order,
            "type": self.type,
            "target": self.target,
            "key": self.key,
            "mods": list(self.mods),
        }
        if include_argv and self.type == "command":
            out["argv"] = list(self.argv)
        return out

    def to_storage_dict(self) -> dict[str, Any]:
        data: dict[str, Any] = {
            "id": self.id,
            "label": self.label,
            "icon": self.icon,
            "group": self.group,
            "type": self.type,
            "pinned": self.pinned,
            "order": self.order,
        }
        if self.type in ("app", "shortcut") and self.target:
            data["target"] = self.target
        if self.type in ("hotkey", "media_key") and self.key:
            data["key"] = self.key
        if self.type == "hotkey" and self.mods:
            data["mods"] = list(self.mods)
        if self.type == "command":
            data["argv"] = list(self.argv)
        return data


class ShortcutsController:
    """Loads whitelisted actions from shortcuts.json and executes by ID only."""

    def __init__(
        self,
        path: Path,
        input_ctrl: InputController,
        *,
        dry_run: bool = False,
    ) -> None:
        self.path = path
        self.input_ctrl = input_ctrl
        self.dry_run = dry_run
        self._lock = threading.RLock()
        self._entries: dict[str, ShortcutEntry] = {}
        self.executed: list[str] = []
        self.reload()

    def reload(self) -> None:
        with self._lock:
            self._entries.clear()
            if not self.path.exists():
                logger.warning("shortcuts.json not found at %s", self.path)
                return
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            items = raw.get("shortcuts", []) if isinstance(raw, dict) else []
            for idx, item in enumerate(items):
                if not isinstance(item, dict):
                    continue
                sid = str(item.get("id", "")).strip()
                stype = str(item.get("type", "")).strip()
                if not sid or stype not in VALID_TYPES:
                    continue
                if stype == "command":
                    argv = item.get("argv")
                    if (
                        not isinstance(argv, list)
                        or not argv
                        or not all(isinstance(x, str) for x in argv)
                    ):
                        continue
                    argv_t = tuple(argv)
                else:
                    argv_t = ()
                mods = item.get("mods")
                mods_t = tuple(str(m) for m in mods) if isinstance(mods, list) else ()
                raw_order = item.get("order")
                order = int(raw_order) if isinstance(raw_order, int) else idx
                self._entries[sid] = ShortcutEntry(
                    id=sid,
                    label=str(item.get("label", sid)),
                    icon=str(item.get("icon", "bolt")),
                    group=str(item.get("group", "General")),
                    type=stype,
                    target=str(item.get("target", "")),
                    key=str(item.get("key", "")),
                    mods=mods_t,
                    argv=argv_t,
                    pinned=bool(item.get("pinned", False)),
                    order=order,
                )

    def _sorted_entries_locked(self) -> list[ShortcutEntry]:
        return sorted(self._entries.values(), key=lambda e: (e.order, e.id))

    def _save_atomic_locked(self) -> None:
        ordered = self._sorted_entries_locked()
        payload = {"shortcuts": [e.to_storage_dict() for e in ordered]}
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = self.path.with_suffix(".json.tmp")
        tmp_path.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        os.replace(tmp_path, self.path)

    def list_public(self, *, include_argv: bool = False) -> list[dict[str, Any]]:
        with self._lock:
            return [
                entry.public_dict(include_argv=include_argv)
                for entry in self._sorted_entries_locked()
            ]

    def create(self, payload: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            sid = str(payload.get("id", "")).strip()
            if not _ID_RE.match(sid):
                raise ValueError("Invalid shortcut id (use letters, digits, _ or -)")
            if sid in self._entries:
                raise ValueError(f"Shortcut id '{sid}' already exists")
            stype = str(payload.get("type", "")).strip()
            if stype == "command":
                raise PermissionError("Creating command shortcuts via HTTP is forbidden")
            if stype not in GUI_WRITABLE_TYPES:
                raise ValueError(f"Unsupported shortcut type: {stype!r}")

            label = str(payload.get("label", "")).strip() or sid
            icon = str(payload.get("icon", "bolt")).strip() or "bolt"
            group = str(payload.get("group", "Ứng dụng")).strip() or "Ứng dụng"
            target = str(payload.get("target", "")).strip()
            key = str(payload.get("key", "")).strip()
            raw_mods = payload.get("mods") or []
            mods_t = (
                tuple(str(m).strip() for m in raw_mods if str(m).strip())
                if isinstance(raw_mods, list)
                else ()
            )
            pinned = bool(payload.get("pinned", False))
            raw_order = payload.get("order")
            next_order = (
                int(raw_order)
                if isinstance(raw_order, int)
                else (max((e.order for e in self._entries.values()), default=-1) + 1)
            )

            self._validate_type_fields(stype, target=target, key=key)
            entry = ShortcutEntry(
                id=sid,
                label=label,
                icon=icon,
                group=group,
                type=stype,
                target=target,
                key=key,
                mods=mods_t,
                argv=(),
                pinned=pinned,
                order=next_order,
            )
            self._entries[sid] = entry
            self._save_atomic_locked()
            self.reload()
            return self._entries[sid].public_dict(include_argv=False)

    def update(self, shortcut_id: str, patch: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            existing = self._entries.get(shortcut_id)
            if existing is None:
                raise KeyError(shortcut_id)

            new_type = str(patch.get("type", existing.type)).strip()
            if "argv" in patch and patch["argv"] is not None:
                raise PermissionError("Modifying command argv via HTTP is forbidden")
            if new_type != existing.type:
                if new_type == "command" or existing.type == "command":
                    raise PermissionError("Changing command shortcut type via HTTP is forbidden")
                if new_type not in GUI_WRITABLE_TYPES:
                    raise ValueError(f"Unsupported shortcut type: {new_type!r}")

            label = str(patch.get("label", existing.label)).strip() or existing.label
            icon = str(patch.get("icon", existing.icon)).strip() or existing.icon
            group = str(patch.get("group", existing.group)).strip() or existing.group
            pinned = (
                bool(patch["pinned"])
                if "pinned" in patch and patch["pinned"] is not None
                else existing.pinned
            )
            order = (
                int(patch["order"])
                if "order" in patch and isinstance(patch["order"], int)
                else existing.order
            )

            if existing.type == "command":
                # Allow safe metadata updates (label, icon, group, pinned, order) only.
                updated = ShortcutEntry(
                    id=existing.id,
                    label=label,
                    icon=icon,
                    group=group,
                    type=existing.type,
                    target=existing.target,
                    key=existing.key,
                    mods=existing.mods,
                    argv=existing.argv,
                    pinned=pinned,
                    order=order,
                )
            else:
                target = str(patch.get("target", existing.target)).strip()
                key = str(patch.get("key", existing.key)).strip()
                raw_mods = patch.get("mods", list(existing.mods))
                mods_t = (
                    tuple(str(m).strip() for m in raw_mods if str(m).strip())
                    if isinstance(raw_mods, list)
                    else existing.mods
                )
                self._validate_type_fields(new_type, target=target, key=key)
                updated = ShortcutEntry(
                    id=existing.id,
                    label=label,
                    icon=icon,
                    group=group,
                    type=new_type,
                    target=target,
                    key=key,
                    mods=mods_t,
                    argv=(),
                    pinned=pinned,
                    order=order,
                )

            self._entries[shortcut_id] = updated
            self._save_atomic_locked()
            self.reload()
            return self._entries[shortcut_id].public_dict(include_argv=False)

    def delete(self, shortcut_id: str) -> None:
        with self._lock:
            if shortcut_id not in self._entries:
                raise KeyError(shortcut_id)
            del self._entries[shortcut_id]
            self._save_atomic_locked()
            self.reload()

    def reorder(self, ids: list[str]) -> list[dict[str, Any]]:
        """Atomically reassign sequential order (0..N-1) and persist once."""
        with self._lock:
            if not ids:
                raise ValueError("ids list must not be empty")
            seen: set[str] = set()
            ordered_ids: list[str] = []
            for raw_id in ids:
                sid = str(raw_id).strip()
                if not sid or sid in seen:
                    continue
                if sid not in self._entries:
                    raise KeyError(sid)
                seen.add(sid)
                ordered_ids.append(sid)
            # Keep any omitted entries at the end in their previous relative order.
            for entry in self._sorted_entries_locked():
                if entry.id not in seen:
                    ordered_ids.append(entry.id)
            for idx, sid in enumerate(ordered_ids):
                e = self._entries[sid]
                self._entries[sid] = ShortcutEntry(
                    id=e.id,
                    label=e.label,
                    icon=e.icon,
                    group=e.group,
                    type=e.type,
                    target=e.target,
                    key=e.key,
                    mods=e.mods,
                    argv=e.argv,
                    pinned=e.pinned,
                    order=idx,
                )
            self._save_atomic_locked()
            self.reload()
            return [
                entry.public_dict(include_argv=False) for entry in self._sorted_entries_locked()
            ]

    @staticmethod
    def _validate_type_fields(stype: str, *, target: str, key: str) -> None:
        if stype in ("app", "shortcut") and not target:
            raise ValueError(f"Shortcut type '{stype}' requires non-empty target")
        if stype in ("hotkey", "media_key") and not key:
            raise ValueError(f"Shortcut type '{stype}' requires non-empty key")

    def execute(self, shortcut_id: str) -> dict[str, Any]:
        with self._lock:
            entry = self._entries.get(shortcut_id)
        if entry is None:
            raise KeyError(shortcut_id)

        self.executed.append(shortcut_id)
        if self.dry_run:
            return {"ok": True, "id": entry.id, "type": entry.type, "dry_run": True}

        if entry.type == "app":
            if not entry.target:
                raise ValueError(f"Shortcut {entry.id} missing app target")
            subprocess.Popen(
                ["/usr/bin/open", "-a", entry.target],
                shell=False,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        elif entry.type == "shortcut":
            if not entry.target:
                raise ValueError(f"Shortcut {entry.id} missing shortcut name")
            subprocess.Popen(
                ["/usr/bin/shortcuts", "run", entry.target],
                shell=False,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        elif entry.type == "hotkey":
            if not entry.key:
                raise ValueError(f"Shortcut {entry.id} missing key")
            self.input_ctrl.key(entry.key, list(entry.mods))
        elif entry.type == "media_key":
            if not entry.key:
                raise ValueError(f"Shortcut {entry.id} missing media key")
            self.input_ctrl.media_key(entry.key)
        elif entry.type == "command":
            subprocess.Popen(
                list(entry.argv),
                shell=False,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )

        logger.info("Executed shortcut id=%s type=%s", entry.id, entry.type)
        return {"ok": True, "id": entry.id, "type": entry.type}
