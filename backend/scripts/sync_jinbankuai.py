"""Poll Gitee and merge the standalone module into Hede. No checkout, push or service restart."""
from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from logging.handlers import RotatingFileHandler

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / "outputs/jinbankuai-sync"
REPO = CACHE / "upstream.git"
URL = "https://gitee.com/wei-jijian/jinbankuai.git"
BRANCHES = ("codex/procurement-8137-20261215", "main")
REVISION = Path("backend/jinbankuai/upstream-revision.txt")
PROTECTED = {
    "backend/api/routes/auth.py", "backend/api/business_access.py", "backend/domain/purchase_access.py",
    "backend/storage/db.py", "backend/storage/models.py", "backend/storage/style_images.py",
    "frontend/app/jinbankuai/layout.tsx", "frontend/lib/workspace-pages.ts",
    "frontend/components/jinbankuai/auth-session.tsx", "frontend/components/jinbankuai/workspace-tabs.ts",
}
LOCAL_UI = ("badge", "confirmation-dialog", "image-preview-dialog", "mobile-page-header",
            "native-select", "skeleton", "zoomable-image")


class ReviewNeeded(Exception):
    """Stop the complete batch before changing the worktree."""


def run(*args, cwd=None, allowed=(0,)):
    result = subprocess.run(args, cwd=cwd or ROOT, capture_output=True, timeout=180, stdin=subprocess.DEVNULL,
                            env=dict(os.environ, GIT_TERMINAL_PROMPT="0", GCM_INTERACTIVE="Never",
                                     GIT_LITERAL_PATHSPECS="1"))
    if result.returncode not in allowed:
        message = result.stderr.decode("utf8", "replace")[:800]
        raise ReviewNeeded(f"{args[0]} exited {result.returncode}: {message}")
    return result


def git(*args):
    return run("git", "--git-dir", REPO, *args).stdout.decode("utf8")


def fetch():
    if not REPO.exists():
        run("git", "init", "--bare", REPO)
    # Fetch into a separate namespace, never the main project's .git or E: checkout.
    git("fetch", "--atomic", "--prune", "--no-tags", "--no-recurse-submodules",
        URL, "+refs/heads/*:refs/remotes/gitee/*")


def ancestor(old, new):
    return run("git", "--git-dir", REPO, "merge-base", "--is-ancestor", old, new,
               allowed=(0, 1)).returncode == 0


def select_revision(base, heads):
    tips = [heads[name] for name in BRANCHES if name in heads]
    for tip in tips:
        if ancestor(base, tip) and all(ancestor(other, tip) for other in tips if other != tip):
            return tip
    raise ReviewNeeded("上游分支分叉、被回退或缺失，请核对分支，未覆盖本地代码")


def destination(name):
    if name.startswith(("docs/", "frontend/docs/", "backend/docs/", "frontend/tests/", "backend/tests/")) \
            or name.endswith(".md"):
        return None
    if name in PROTECTED or not re.fullmatch(r"[a-zA-Z0-9_./\[\]-]+", name):
        raise ReviewNeeded(f"受保护或未映射的文件: {name}")
    if any(not part or part.startswith(".") or part.endswith(".") or
           re.fullmatch(r"(?i)(con|prn|aux|nul|com\d|lpt\d)(\..*)?", part) for part in name.split("/")):
        raise ReviewNeeded(f"无效路径: {name}")
    if name.startswith(("backend/api/", "backend/domain/", "backend/storage/")) and name.endswith(".py"):
        return Path(name.replace("backend/", "backend/jinbankuai/", 1))
    if name.startswith(("frontend/app/jinbankuai/", "frontend/components/jinbankuai/", "frontend/lib/")) \
            and name.endswith((".ts", ".tsx", ".css")):
        return Path(name.replace("frontend/lib/", "frontend/lib/jinbankuai/", 1))
    raise ReviewNeeded(f"需人工接入的文件: {name}")


def adapt(name, content):
    content = content.replace("\r\n", "\n")
    if name.endswith(".py"):
        return re.sub(r"^([ \t]*(?:from|import) )(api|storage|domain|config)(?=\.| |$)",
                      r"\1jinbankuai.\2", content, flags=re.M)
    content = re.sub(r"@/lib/(?!jinbankuai/)", "@/lib/jinbankuai/", content)
    content = content.replace("@/components/auth/auth-session", "@/components/jinbankuai/auth-session")
    content = content.replace("@/components/workspace-tabs", "@/components/jinbankuai/workspace-tabs")
    for item in LOCAL_UI:
        content = content.replace("@/components/ui/" + item + '"', "@/components/jinbankuai/ui/" + item + '"')
    return content


def merge(tmp, name, local, base, remote):
    if local == base or local == remote:
        return remote
    files = [tmp / key for key in ("local", "base", "remote")]
    for path, data in zip(files, (local, base, remote)):
        path.write_bytes(data.encode())
    result = run("git", "merge-file", "-p", *files, allowed=range(128))
    if result.returncode:
        raise ReviewNeeded(f"三方合并冲突: {name}")
    return result.stdout.decode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read(path):
    return path.read_bytes() if path.exists() else None


def plan(base, tip, tmp, managed):
    changes = {}
    seen = set()
    diff = git("diff", "--no-renames", "--raw", "--no-abbrev", "-z", base, tip).rstrip("\0").split("\0")
    for info, name in zip(diff[::2], diff[1::2]):
        path = destination(name)
        if path is None:
            continue
        oldmode, newmode, old, new, action = info[1:].split()
        if action not in ("A", "M") or newmode != "100644" or oldmode not in ("000000", "100644"):
            raise ReviewNeeded(f"文件删除、重命名或模式变更: {name}")
        full = ROOT / path
        if full.resolve() != full or path.as_posix().casefold() in seen:
            raise ReviewNeeded(f"路径冲突或链接: {path}")
        seen.add(path.as_posix().casefold())
        before = read(full)
        if (action == "A") != (before is None):
            raise ReviewNeeded(f"本地文件缺失或同名: {path}")
        if before is not None:
            dirty = run("git", "--no-optional-locks", "status", "--porcelain", "--", path).stdout
            if dirty and managed.get(path.as_posix()) != digest(before):
                raise ReviewNeeded(f"本地有未同步的编辑: {path}")
        after = adapt(name, git("cat-file", "blob", new))
        if before is not None:
            local = before.decode().replace("\r\n", "\n")
            after = merge(tmp, name, local, adapt(name, git("cat-file", "blob", old)), after)
            if b"\r\n" in before:
                after = after.replace("\n", "\r\n")
        if after.encode() != before:
            changes[path] = (before, after.encode())
    return changes


def validate(tmp, changes):
    frontend = False
    for path, (_, data) in changes.items():
        if path.suffix == ".py":
            compile(data, str(path), "exec")
        else:
            staged = tmp / path
            staged.parent.mkdir(parents=True, exist_ok=True)
            staged.write_bytes(data)
            frontend = True
    if frontend:
        run("node", "tools/check-jinbankuai-sync.cjs", tmp / "frontend", cwd=ROOT / "frontend")


def replace(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        temp = Path(handle.name)
        handle.write(data)
    try:
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def publish(changes, managed, tip):
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-%f")
    backup = CACHE / "backups" / (stamp + "-" + tip[:10])
    backup.mkdir(parents=True)
    saved = dict(managed)
    for path, (before, after) in changes.items():
        if before is not None:
            replace(backup / path, before)
        saved[path.as_posix()] = digest(after)
    replace(backup / "changes.json", json.dumps({
        path.as_posix(): "add" if old is None else "modify" for path, (old, _) in changes.items()
    }, indent=2).encode())
    written = []
    try:
        for path, (before, after) in changes.items():
            dest = ROOT / path
            if dest.resolve() != dest or read(dest) != before:
                raise ReviewNeeded(f"检查期间发生本地变更: {path}")
            replace(dest, after)
            written.append(path)
        replace(CACHE / "managed.json", json.dumps(saved, indent=2, sort_keys=True).encode())
    except Exception:
        for path in reversed(written):
            dest = ROOT / path
            before, after = changes[path]
            if read(dest) == after:
                if before is None:
                    dest.unlink()
                else:
                    replace(dest, before)
        raise
    logging.info("备份 %s", backup)


def sync(apply):
    revision = (ROOT / REVISION).read_bytes()
    base = revision.decode().strip()
    if not re.fullmatch("[0-9a-f]{40}", base):
        raise ReviewNeeded("上游版本号无效")
    fetch()
    heads = dict(line.split() for line in git(
        "for-each-ref", "--format=%(refname:strip=3) %(objectname)", "refs/remotes/gitee"
    ).splitlines())
    tip = select_revision(base, heads)
    if base == tip:
        return "已是最新版本 " + base
    if run("git", "branch", "--show-current").stdout.strip() != b"main":
        raise ReviewNeeded("本地未处于 main 分支")
    managed = json.loads(read(CACHE / "managed.json") or b"{}")
    with tempfile.TemporaryDirectory(dir=CACHE) as folder:
        changes = plan(base, tip, Path(folder), managed)
        validate(Path(folder), changes)
    message = f"{base[:10]} -> {tip[:10]}，{len(changes)} 个业务文件"
    if not apply:
        return "待同步 " + message
    changes[REVISION] = (revision, (tip + "\n").encode())
    publish(changes, managed, tip)
    return "同步成功 " + message


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Apply a validated update to the local workspace")
    args = parser.parse_args()
    CACHE.mkdir(parents=True, exist_ok=True)
    handlers = [RotatingFileHandler(CACHE / "sync.log", maxBytes=1_000_000, backupCount=4, encoding="utf-8")]
    if sys.stderr:
        handlers.append(logging.StreamHandler())
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", handlers=handlers)
    with (CACHE / "sync.lock").open("a+b") as lock:
        try:
            if os.name == "nt":
                import msvcrt
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            logging.warning("已有同步任务在运行")
            return 1
        try:
            logging.info(sync(args.apply))
        except Exception as error:
            logging.error("未完成同步: %s", error)
            return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
