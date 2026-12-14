"""建表（只建 jbk_* 新表，不动业务库已有表）。

用法：
    cd backend
    .venv/Scripts/python.exe scripts/init_db.py          # 建表
    .venv/Scripts/python.exe scripts/init_db.py --check  # 只检查连接

正式环境走 alembic 迁移；这个脚本用于本地快速起库。
"""

import sys
from pathlib import Path


from sqlalchemy import inspect  # noqa: E402

from jinbankuai.storage.db import get_engine  # noqa: E402
from jinbankuai.storage.db import Base  # noqa: E402
from jinbankuai.storage import models  # noqa: E402,F401  注册模型
from jinbankuai.storage.models import SCHEMA  # noqa: E402


def jbk_tables(insp) -> set[str]:
    return {t for t in insp.get_table_names(schema=SCHEMA) if t.startswith("jbk_")}


def main() -> int:
    engine = get_engine()
    insp = inspect(engine)

    if "--check" in sys.argv:
        with engine.connect() as conn:
            version = conn.exec_driver_sql("SELECT version()").scalar()
        print(f"连接正常：{version[:60]}")
        jbk = sorted(jbk_tables(insp))
        print(f"已有 jbk_ 表：{jbk or '无'}")
        return 0

    before = jbk_tables(insp)
    Base.metadata.create_all(engine)
    after = jbk_tables(inspect(engine))
    created = sorted(after - before)
    print(f"新建表：{created or '无（已存在）'}")
    print(f"当前 jbk_ 表：{sorted(after)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
