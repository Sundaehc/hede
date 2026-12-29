"""Use isolated local Git repositories, never the configured Gitee remote."""
from pathlib import Path
import subprocess

import pytest

from scripts import sync_jinbankuai as sync


SOURCE = "backend/domain/example.py"
TARGET = Path("backend/jinbankuai/domain/example.py")
BASE = "from domain import flow\n\nA = 1\nB = 2\nC = 3\nD = 4\n"
LOCAL = BASE.replace("from domain", "from jinbankuai.domain").replace("A = 1", "A = 10")


def git(path, *args):
    return subprocess.check_output(["git", "-C", path, *args]).decode().strip()


def commit(path, name="test"):
    git(path, "add", ".")
    git(path, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", name)
    return git(path, "rev-parse", "HEAD")


def write(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content.encode())


@pytest.fixture
def repos(tmp_path, monkeypatch):
    local, upstream, cache = [tmp_path / name for name in ("local", "upstream", "cache")]
    for path in (local, upstream):
        path.mkdir()
        git(path, "init", "-q", "-b", "main")
    cache.mkdir()
    write(upstream / SOURCE, BASE)
    old = commit(upstream)
    git(upstream, "checkout", "-qb", sync.BRANCHES[0])
    write(local / sync.REVISION, old + "\n")
    write(local / TARGET, LOCAL)
    commit(local)
    for name, value in {"ROOT": local, "CACHE": cache, "REPO": cache / "repo.git", "URL": str(upstream)}.items():
        monkeypatch.setattr(sync, name, value)
    return local, upstream, old


def test_incremental_merges_preserve_customizations_and_do_not_commit(repos):
    local, upstream, old = repos
    write(upstream / SOURCE, BASE.replace("D = 4", "D = 5"))
    write(upstream / "backend/api/new.py", "from storage import models\n")
    first = commit(upstream)
    assert "待同步" in sync.sync(False)
    assert (local / TARGET).read_text() == LOCAL
    assert (local / sync.REVISION).read_text().strip() == old
    assert "同步成功" in sync.sync(True)
    assert (local / TARGET).read_text() == LOCAL.replace("D = 4", "D = 5")
    assert (local / "backend/jinbankuai/api/new.py").read_text() == "from jinbankuai.storage import models\n"
    assert (local / sync.REVISION).read_text().strip() == first
    assert "已是最新版本" in sync.sync(True)
    git(upstream, "checkout", "-q", "main")
    git(upstream, "merge", "--ff-only", first)
    write(upstream / SOURCE, BASE.replace("D = 4", "D = 6"))
    second = commit(upstream)
    assert "同步成功" in sync.sync(True)
    assert (local / TARGET).read_text() == LOCAL.replace("D = 4", "D = 6")
    assert (local / sync.REVISION).read_text().strip() == second
    assert git(local, "rev-list", "--count", "HEAD") == "1"
    assert not git(local, "diff", "--cached", "--name-only")


@pytest.mark.parametrize("reason", ["dirty", "conflict", "protected", "delete", "diverged", "syntax"])
def test_failed_batch_never_advances_or_publishes_any_file(repos, reason):
    local, upstream, old = repos
    write(upstream / "backend/api/new.py", "new = True\n")
    write(upstream / SOURCE, BASE.replace("D = 4", "D = 5"))
    if reason == "dirty":
        write(local / TARGET, LOCAL + "# local draft\n")
    elif reason == "conflict":
        write(upstream / SOURCE, BASE.replace("A = 1", "A = 20"))
    elif reason == "protected":
        write(upstream / "backend/api/routes/auth.py", "example = True\n")
    elif reason == "delete":
        (upstream / SOURCE).unlink()
    elif reason == "syntax":
        write(upstream / SOURCE, BASE + "def invalid(\n")
    commit(upstream)
    if reason == "diverged":
        git(upstream, "checkout", "-q", "main")
        write(upstream / SOURCE, BASE + "other = 1\n")
        commit(upstream)
    previous = (local / TARGET).read_bytes()
    with pytest.raises((sync.ReviewNeeded, SyntaxError)):
        sync.sync(True)
    assert (local / TARGET).read_bytes() == previous
    assert not (local / "backend/jinbankuai/api/new.py").exists()
    assert (local / sync.REVISION).read_text().strip() == old


def test_partial_publish_rolls_back_if_another_edit_arrives(repos):
    local, _, _ = repos
    other = Path("frontend/lib/jinbankuai/other.ts")
    write(local / other, "user draft")
    with pytest.raises(sync.ReviewNeeded):
        sync.publish({TARGET: (LOCAL.encode(), b"change"), other: (None, b"new")}, {}, "abc")
    assert (local / TARGET).read_text() == LOCAL
    assert (local / other).read_text() == "user draft"


def test_scope_and_import_conversion():
    assert sync.destination("frontend/lib/types.ts") == Path("frontend/lib/jinbankuai/types.ts")
    assert sync.destination("frontend/tests/test.mjs") is None
    for name in ("backend/api/../config.py", "backend/.env", "backend/api/routes/auth.py",
                 "backend/alembic/versions/change.py", "frontend/package.json", "frontend/app/jinbankuai/../x.ts"):
        with pytest.raises(sync.ReviewNeeded):
            sync.destination(name)
    assert sync.adapt("page.tsx", 'import { listStyles } from "@/lib/api"') == (
        'import { listStyles } from "@/lib/jinbankuai/api"')
