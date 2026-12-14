"""Update the configured hours for the six workflow positions."""

import os
import re

from alembic import op
from sqlalchemy import text

revision = "20261208_0032"
down_revision = "20261204_0031"
branch_labels = None
depends_on = None

SCHEMA = os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"
STANDARDS = {
    "03B": ("下单审批", 24, None),
    "07": ("登记QC", 48, None),
    "07A": ("试穿/签署确认样", 72, None),
    "09": ("拍摄", 120, 240),
    "10": ("定价", None, 240),
    "11": ("出货/质检", None, 240),
}


def _update(*, upgrade: bool) -> None:
    if not re.fullmatch(r"[a-zA-Z_][a-zA-Z_0-9]*", SCHEMA):
        raise ValueError("Invalid workflow schema")
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("SET LOCAL statement_timeout = '15s'")
    conn = op.get_bind()
    for code, (name, new_hours, old_hours) in STANDARDS.items():
        hours = new_hours if upgrade else old_hours
        result = conn.execute(
            text(f'''update "{SCHEMA}".jbk_node_days
                set hours = :hours, days = cast(:hours as numeric) / 24
                where node_no = :code and node_name = :name'''),
            {"hours": hours, "code": code, "name": name},
        )
        if result.rowcount != 1:
            raise RuntimeError(f"须先核对节点 {code} 的现有配置")


def upgrade() -> None:
    _update(upgrade=True)


def downgrade() -> None:
    _update(upgrade=False)
