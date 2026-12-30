from __future__ import annotations

import os
from pathlib import Path
from shutil import copyfileobj
from stat import S_ISREG
from tempfile import NamedTemporaryFile

from fileio.image_paths import relative_image_path


IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}


class ImageMatcher:
    def __init__(self, root: Path):
        self.root = root
        self.index = self._build_index(root)

    def _build_index(self, root: Path) -> dict[str, str]:
        index: dict[str, str] = {}
        pending = [os.fspath(root)]
        while pending:
            directory = pending.pop()
            children = []
            try:
                # Reuse the directory listing's metadata instead of a network stat per file.
                with os.scandir(directory) as entries:
                    for entry in entries:
                        try:
                            if entry.is_dir(follow_symlinks=False):
                                if not entry.is_junction():
                                    children.append(entry.path)
                                continue
                            stem, suffix = os.path.splitext(entry.name)
                            if suffix.lower() in IMAGE_EXTENSIONS and entry.is_file():
                                index.setdefault(stem.strip(), entry.path)
                        except OSError:
                            continue
            except OSError:
                continue
            pending.extend(reversed(children))

        return index

    def find(self, original_sku: object) -> str | None:
        if original_sku is None:
            return None
        return self.index.get(str(original_sku).strip())

    def refresh(self) -> None:
        self.index = self._build_index(self.root)

    def find_with_refresh(self, original_sku: object) -> str | None:
        found = self.find(original_sku)
        if found:
            return found
        self.refresh()
        return self.find(original_sku)


class DailyImageMatcher:
    def __init__(self, root: Path, fallback_roots: tuple[Path, ...] = ()):
        self.root = root
        self._primary = ImageMatcher(root)
        self._available_paths = {Path(path) for path in self._primary.index.values()}
        self._path_checks: dict[Path, bool | None] = {}
        self._fallback_roots = fallback_roots
        self._fallback_matchers: dict[Path, ImageMatcher] = {}
        self.copy_failures = 0

    def check_path(self, stored_path: str) -> bool | None:
        """Return None if the shared file could not be checked."""
        relative = relative_image_path(stored_path, self.root)
        if relative is None or relative.anchor or not relative.parts or ".." in relative.parts:
            return False
        path = self.root / relative
        if path in self._available_paths:
            return True
        if path not in self._path_checks:
            try:
                self._path_checks[path] = S_ISREG(path.stat().st_mode)
            except OSError as error:
                # Windows can also classify an unavailable network path as FileNotFoundError.
                confirmed_missing = (
                    isinstance(error, (FileNotFoundError, NotADirectoryError))
                    and getattr(error, "winerror", None) in {None, 2, 3, 267}
                )
                self._path_checks[path] = False if confirmed_missing else None
        return self._path_checks[path]

    def find(self, original_sku: object) -> str | None:
        candidate = self._primary.find(original_sku)
        if candidate and _readable_image(Path(candidate), self.root) is not None:
            return candidate

        for root in self._fallback_roots:
            if root not in self._fallback_matchers:
                self._fallback_matchers[root] = ImageMatcher(root)
            candidate = self._fallback_matchers[root].find(original_sku)
            source = _readable_image(Path(candidate), root) if candidate else None
            if source is None:
                continue
            destination = self.root / Path(candidate).name
            try:
                if _readable_image(destination, self.root) is None:
                    _copy_image_if_absent(source, destination)
            except OSError:
                self.copy_failures += 1
                continue
            if _readable_image(destination, self.root) is not None:
                self._primary.index[destination.stem.strip()] = str(destination)
                return str(destination)
            self.copy_failures += 1
        return None


def _readable_image(path: Path, root: Path) -> Path | None:
    try:
        resolved = path.resolve(strict=True)
        resolved.relative_to(root.resolve(strict=True))
        if resolved.is_file():
            with resolved.open("rb") as image:
                if image.read(1):
                    return resolved
    except (OSError, ValueError):
        pass
    return None


def _copy_image_if_absent(source: Path, destination: Path) -> None:
    temporary_path = None
    try:
        with source.open("rb") as original, NamedTemporaryFile(
            dir=destination.parent, prefix=".image-refresh-", suffix=".tmp", delete=False
        ) as temporary:
            temporary_path = Path(temporary.name)
            copyfileobj(original, temporary)
        try:
            # Publish the full file atomically without replacing another writer's result.
            if os.name == "nt":
                temporary_path.rename(destination)
            else:
                os.link(temporary_path, destination)
        except FileExistsError:
            pass
    finally:
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)
