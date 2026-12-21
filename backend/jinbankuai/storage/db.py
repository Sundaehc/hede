"""数据库连接与会话管理。

规范 5.2：连接串只从环境变量读，不写进代码；
金额字段用 Numeric，不用 float；查询在数据库做，不拉到 Python 循环。
"""

from fastapi import Request
from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from jinbankuai.config import get_settings


class Base(DeclarativeBase):
    """所有表的基类。建表时只建 jbk_ 前缀的表，不碰业务库已有表。"""


# 全局单例。uvicorn --reload 时每个 worker 各自持有一份，
# 不要在这里存任何跟请求相关的状态。
_engine = None
_SessionLocal = None


def get_engine():
    """懒加载引擎。

    pool_pre_ping=True：连接池里的连接在取用前先 ping 一次，
    避免 PG 那边超时断开后拿到死连接报错。
    """
    global _engine
    if _engine is None:
        _engine = create_engine(
            get_settings().database_url,
            pool_pre_ping=True,
            pool_size=5,
            max_overflow=10,
            future=True,
            # 会话时区钉死 UTC。不钉的话，PG 会按服务端/客户端时区把 timestamptz
            # 转成 +08:00 返回，而代码里 datetime.now(timezone.utc) 写出去的还是 Z 结尾，
            # 同一个时刻在「刚写完的内存对象」和「回读的数据库值」里成了两种字符串。
            # 用户 2026-11-17：前端因为这个误判成"回读不一致"。
            connect_args={"options": "-c timezone=UTC"},
        )
    return _engine


def get_session_factory():
    """懒加载会话工厂。

    expire_on_commit=False：commit 之后对象属性还能读，
    否则返回给前端时已经 detached，一访问字段就报错。
    """
    global _SessionLocal
    if _SessionLocal is None:
        _SessionLocal = sessionmaker(bind=get_engine(), expire_on_commit=False, future=True)
    return _SessionLocal


def get_db(request: Request):
    """FastAPI 依赖：每个请求一个会话，请求结束自动关闭。

    用法：
        def 某个接口(db: Session = Depends(get_db)):
            ...
    """
    session = get_session_factory()()
    try:
        # 仅当前请求使用所在应用的 US3 客户端，避免测试与正式环境共用索引。
        session.info["us3_image_storage"] = getattr(request.app.state, "us3_image_storage", None)
        yield session
    finally:
        session.close()
