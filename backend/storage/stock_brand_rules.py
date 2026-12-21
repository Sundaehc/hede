"""Persist one independently versioned replenishment configuration per brand."""
from datetime import datetime, timezone

from sqlalchemy import JSON, Column, DateTime, Integer, MetaData, Table, Text, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from domain.stock_brand_rules import DEFAULTS, MEN, validate
from storage.stock_alert_rules import RuleConflict


BRAND_RULES = Table(
    "stock_brand_rules", MetaData(),
    Column("brand", Text, primary_key=True),
    Column("settings", JSON, nullable=False),
    Column("version", Integer, nullable=False),
    Column("updated_at", DateTime(timezone=True), nullable=False),
    Column("updated_by", Integer),
)


class StockBrandRuleRepository:
    def __init__(self, engine):
        self.engine = engine

    def _insert(self, connection, **data):
        insert = sqlite_insert if connection.dialect.name == "sqlite" else pg_insert
        return connection.execute(insert(BRAND_RULES).values(**data).on_conflict_do_nothing(
            index_elements=["brand"]))

    def create_tables(self):
        with self.engine.begin() as conn:
            BRAND_RULES.create(conn, checkfirst=True)
            now = datetime.now(timezone.utc)
            for brand, values in DEFAULTS.items():
                self._insert(conn, brand=brand, settings=validate(brand, values), version=1, updated_at=now)

    def get(self, brand, *, connection=None):
        if brand not in DEFAULTS:
            raise ValueError("该品牌未启用品牌规则")
        if connection is None:
            with self.engine.connect() as conn:
                return self.get(brand, connection=conn)
        row = connection.execute(select(BRAND_RULES).where(BRAND_RULES.c.brand == brand)).mappings().one_or_none()
        if row is None:
            return dict(brand=brand, values=validate(brand, DEFAULTS[brand]), version=0, updated_at=None)
        settings = row["settings"]
        # Older installations have the seven-size templates only. Keep all saved overrides.
        if brand == MEN and isinstance(settings, dict) and "extended" not in settings:
            settings = {**settings, "extended": DEFAULTS[MEN]["extended"]}
        return dict(brand=brand, values=validate(brand, settings), version=row["version"],
                    updated_at=row["updated_at"])

    def save(self, *, brand, values, version, user_id):
        settings = validate(brand, values)
        changes = dict(settings=settings, version=version + 1, updated_at=datetime.now(timezone.utc),
                       updated_by=user_id)
        with self.engine.begin() as conn:
            if version == 0:
                result = self._insert(conn, brand=brand, **changes)
            else:
                result = conn.execute(update(BRAND_RULES).where(
                    BRAND_RULES.c.brand == brand, BRAND_RULES.c.version == version).values(**changes))
            if result.rowcount != 1:
                raise RuleConflict("该品牌规则已被其他人修改，请重新加载最新版本后再编辑")
            return self.get(brand, connection=conn)


def read_brand_rules(repository, brand, *, connection=None):
    if brand not in DEFAULTS or repository is None:
        return DEFAULTS.get(brand)
    return repository.get(brand, connection=connection)["values"]
