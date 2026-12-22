"""Alembic 环境：连接串从 config 读，不写死在 ini。"""

import os
from logging.config import fileConfig

from alembic import context
from sqlalchemy import engine_from_config, pool
from sqlalchemy.schema import CreateSchema

from jinbankuai.config import get_settings  # noqa: E402
from jinbankuai.storage import models, purchase_demands  # noqa: E402,F401  注册模型
from jinbankuai.storage.db import Base  # noqa: E402
from jinbankuai.storage.models import SCHEMA  # noqa: E402

config = context.config
if config.config_file_name is not None:
    fileConfig(config.config_file_name)

config.set_main_option("sqlalchemy.url", get_settings().database_url)
# 版本表跟着 SCHEMA 走，测试库独立记自己的迁移进度
config.set_main_option("version_table_schema", SCHEMA)
target_metadata = Base.metadata
os.environ["JINBANKUAI_SCHEMA"] = SCHEMA


def include_name(name, type_, parent_names):
    """只比较 jinbankuai schema，不反射 public 和别的 schema。"""
    if type_ == "schema":
        return name == SCHEMA
    return True


def run_migrations_offline() -> None:
    context.configure(
        url=get_settings().database_url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        include_schemas=True,
        include_name=include_name,
        version_table_schema=SCHEMA,
    )
    with context.begin_transaction():
        context.execute(CreateSchema(SCHEMA, if_not_exists=True))
        context.run_migrations()


def run_migrations_online() -> None:
    section = config.get_section(config.config_ini_section, {})
    connectable = engine_from_config(section, prefix="sqlalchemy.", poolclass=pool.NullPool)
    with connectable.connect() as connection:
        if not connection.dialect.has_schema(connection, SCHEMA):
            connection.execute(CreateSchema(SCHEMA, if_not_exists=True))
        connection.commit()
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            include_schemas=True,
            include_name=include_name,
            version_table_schema=SCHEMA,
        )
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
