"""Whitelist-only shortcut loader and executor (shell=False)."""

from __future__ import annotations

import json
import logging
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from daemon.input_ctrl import InputController

logger = logging.getLogger("macremote.shortcuts")

VALID_TYPES = frozenset({"app", "shortcut", "hotkey", "media_key", "command"})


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

    def public_dict(self) -> dict[str, str]:
        return {
            "id": self.id,
            "label": self.label,
            "icon": self.icon,
            "group": self.group,
        }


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
        self._entries: dict[str, ShortcutEntry] = {}
        self.executed: list[str] = []
        self.reload()

    def reload(self) -> None:
        self._entries.clear()
        if not self.path.exists():
            logger.warning("shortcuts.json not found at %s", self.path)
            return
        raw = json.loads(self.path.read_text(encoding="utf-8"))
        items = raw.get("shortcuts", []) if isinstance(raw, dict) else []
        for item in items:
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
            )

    def list_public(self) -> list[dict[str, str]]:
        return [entry.public_dict() for entry in self._entries.values()]

    def execute(self, shortcut_id: str) -> dict[str, Any]:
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
