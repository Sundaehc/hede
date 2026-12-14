"""飞书数据自动同步：买手来源 + 款主表 + 任务表。

用户 2026-11-11：先要「尽快同步」，随后改成「一小时一次、纯后台」。
计划任务用 pythonw.exe 启动（不带控制台），子进程再加 CREATE_NO_WINDOW，
全程不弹黑框。

调用方式（计划任务里）：
    E:\\workplace\\jinbankuai\\backend\\.venv\\Scripts\\pythonw.exe E:\\workplace\\jinbankuai\\backend\\scripts\\auto_sync.py
"""

import subprocess
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PY = ROOT / ".venv" / "Scripts" / "python.exe"
LOG_DIR = ROOT / "logs"
LOG = LOG_DIR / "auto_sync.log"
LOCK = LOG_DIR / "auto_sync.lock"

# 上一轮超过这么久没结束就当它挂了
STALE_LOCK_MINUTES = 10

# 子进程也不弹窗
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def log(msg: str) -> None:
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    line = f"{datetime.now():%Y-%m-%d %H:%M:%S} {msg}\n"
    with LOG.open("a", encoding="utf-8") as f:
        f.write(line)


def run(script: str, pick, *, args: tuple[str, ...] = ()) -> bool:
    try:
        proc = subprocess.run(
            [str(PY), str(ROOT / "scripts" / script), *args],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=600,
            creationflags=NO_WINDOW,
        )
    except subprocess.TimeoutExpired:
        log(f"{script} 超时 600 秒，放弃这一轮")
        return False

    if proc.returncode != 0:
        log(f"{script} 失败 exit={proc.returncode}")
        for line in (proc.stderr or proc.stdout or "").strip().splitlines()[-8:]:
            log(f"    {line}")
        return False

    hits = [ln.strip() for ln in proc.stdout.splitlines() if pick(ln)]
    log(f"{script} OK  " + " | ".join(hits) if hits else f"{script} OK")
    return True


def main() -> int:
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    if LOCK.exists():
        age = datetime.now().timestamp() - LOCK.stat().st_mtime
        if age < STALE_LOCK_MINUTES * 60:
            return 0
        log(f"发现超时锁（{int(age // 60)} 分钟），当作上一轮挂掉，继续")
    LOCK.write_text(str(datetime.now()), encoding="utf-8")
    try:
        ok1 = run(
            "sync_buyer_sources.py",
            lambda s: ("新增" in s) or ("图片：" in s),
        )
        ok2 = run(
            "sync_from_feishu.py",
            lambda s: s.startswith("款：") or s.startswith("任务："),
        )
        # 采购单同步完再判一次：有采购单的款自动过掉下单确认
        ok3 = run(
            "sync_purchase_orders.py",
            lambda s: s.startswith("写入："),
        )
        ok4 = run(
            "backfill_po_status.py",
            lambda s: s.startswith("状态分布") or s.startswith("已提交"),
        )
        ok5 = run(
            "auto_advance.py",
            lambda s: ("已推进" in s) or ("目标节点" in s),
        )
        ok6 = run(
            "sync_completed_details.py",
            lambda s: "扫描目录" in s or s.startswith("已完成 视觉制作"),
            args=("--apply",),
        )
        return 0 if (ok1 and ok2 and ok3 and ok4 and ok5 and ok6) else 1
    finally:
        LOCK.unlink(missing_ok=True)


if __name__ == "__main__":
    sys.exit(main())
