from __future__ import annotations

from sqlalchemy import JSON, Boolean, Column, DateTime, ForeignKey, Index, Integer, MetaData, Table, Text, UniqueConstraint, func


METADATA = MetaData()


AUTH_DEPARTMENT_TABLE = Table(
    "auth_departments",
    METADATA,
    Column("id", Integer, primary_key=True),
    Column("code", Text, nullable=False),
    Column("name", Text, nullable=False),
    Column("created_at", DateTime(timezone=True), server_default=func.now()),
    UniqueConstraint("code", name="uq_auth_departments_code"),
)


AUTH_ROLE_TABLE = Table(
    "auth_roles",
    METADATA,
    Column("id", Integer, primary_key=True),
    Column("code", Text, nullable=False),
    Column("name", Text, nullable=False),
    Column(
        "department_code",
        Text,
        ForeignKey("auth_departments.code", name="fk_auth_roles_department_code", onupdate="CASCADE"),
        nullable=True,
    ),
    Column("description", Text, nullable=True),
    Column("permissions", Text, nullable=False, default=""),
    Column("is_system", Boolean, nullable=False, default=True),
    Column("created_at", DateTime(timezone=True), server_default=func.now()),
    UniqueConstraint("code", name="uq_auth_roles_code"),
)


AUTH_USER_TABLE = Table(
    "auth_users",
    METADATA,
    Column("id", Integer, primary_key=True),
    Column("username", Text, nullable=False),
    Column("password_hash", Text, nullable=False),
    Column("display_name", Text, nullable=False),
    Column(
        "department_code",
        Text,
        ForeignKey("auth_departments.code", name="fk_auth_users_department_code", onupdate="CASCADE"),
        nullable=False,
    ),
    Column(
        "role_code",
        Text,
        ForeignKey("auth_roles.code", name="fk_auth_users_role_code", onupdate="CASCADE"),
        nullable=False,
    ),
    Column("status", Text, nullable=False, default="active"),
    Column("last_login_at", DateTime(timezone=True), nullable=True),
    Column("created_at", DateTime(timezone=True), server_default=func.now()),
    Column("updated_at", DateTime(timezone=True), server_default=func.now(), onupdate=func.now()),
    UniqueConstraint("username", name="uq_auth_users_username"),
)


AUTH_SESSION_TABLE = Table(
    "auth_sessions",
    METADATA,
    Column("id", Integer, primary_key=True),
    Column("user_id", Integer, ForeignKey("auth_users.id", name="fk_auth_sessions_user_id", ondelete="CASCADE"), nullable=False),
    Column("token_hash", Text, nullable=False),
    Column("expires_at", DateTime(timezone=True), nullable=False),
    Column("revoked_at", DateTime(timezone=True), nullable=True),
    Column("ip_address", Text, nullable=True),
    Column("user_agent", Text, nullable=True),
    Column("created_at", DateTime(timezone=True), server_default=func.now()),
    Column("last_seen_at", DateTime(timezone=True), server_default=func.now()),
    UniqueConstraint("token_hash", name="uq_auth_sessions_token_hash"),
)

AUTH_PAGE_ACCESS_TABLE = Table(
    "auth_page_access",
    METADATA,
    Column("user_id", Integer, ForeignKey("auth_users.id", ondelete="CASCADE"), primary_key=True),
    Column("settings", JSON, nullable=False),
)


AUTH_ACCESS_GROUP_TABLE = Table(
    "auth_access_groups", METADATA,
    Column("id", Integer, primary_key=True),
    Column("name", Text, nullable=False, unique=True),
    Column("settings", JSON, nullable=False),
    Column("version", Integer, nullable=False, server_default="1"),
)

AUTH_GROUP_MEMBER_TABLE = Table(
    "auth_group_members", METADATA,
    Column("user_id", Integer, ForeignKey("auth_users.id", ondelete="CASCADE"), primary_key=True),
    Column("group_id", Integer, ForeignKey("auth_access_groups.id", ondelete="RESTRICT"), primary_key=True),
)
Index("idx_auth_group_members_group_id", AUTH_GROUP_MEMBER_TABLE.c.group_id)


Index("idx_auth_sessions_user_id", AUTH_SESSION_TABLE.c.user_id)
Index("idx_auth_sessions_expires_at", AUTH_SESSION_TABLE.c.expires_at)
Index("idx_auth_users_department", AUTH_USER_TABLE.c.department_code)
Index("idx_auth_users_role", AUTH_USER_TABLE.c.role_code)


AUTH_PINNED_PAGE_TAB_TABLE = Table(
    "auth_pinned_page_tabs",
    METADATA,
    Column("user_id", Integer, ForeignKey("auth_users.id", ondelete="CASCADE"), primary_key=True),
    Column("page_path", Text, primary_key=True),
    Column("created_at", DateTime(timezone=True), nullable=False, server_default=func.now()),
)


AUTH_FEISHU_BINDINGS = Table(
    "auth_feishu_bindings",
    METADATA,
    Column("app_id", Text, primary_key=True),
    Column("tenant_key", Text, primary_key=True),
    Column("open_id", Text, primary_key=True),
    Column("user_id", Integer, ForeignKey("auth_users.id", ondelete="CASCADE"), nullable=False),
    Column("avatar_url", Text),
    Column("created_at", DateTime(timezone=True), nullable=False, server_default=func.now()),
    UniqueConstraint("app_id", "tenant_key", "user_id", name="uq_auth_feishu_bindings_user"),
)


AUTH_FEISHU_ATTEMPTS = Table(
    "auth_feishu_attempts",
    METADATA,
    Column("state_hash", Text, primary_key=True),
    Column("browser_hash", Text, nullable=False),
    Column("app_id", Text, nullable=False),
    Column("mode", Text, nullable=False),
    Column("user_id", Integer, ForeignKey("auth_users.id", ondelete="CASCADE")),
    Column("session_hash", Text),
    Column("expires_at", DateTime(timezone=True), nullable=False, index=True),
)


AUTH_FEISHU_OFFBOARDING_EVENTS = Table(
    "auth_feishu_offboarding_events",
    METADATA,
    Column("app_id", Text, primary_key=True),
    Column("tenant_key", Text, primary_key=True),
    Column("event_id", Text, primary_key=True),
    Column("outcome", Text, nullable=False),
    Column("received_at", DateTime(timezone=True), nullable=False, server_default=func.now()),
)


PRODUCT_IMAGE_TOKEN_TABLE = Table(
    "product_image_service_tokens",
    METADATA,
    Column("id", Integer, primary_key=True),
    Column("label", Text, nullable=False),
    Column("token_hash", Text, nullable=False, unique=True),
    Column("created_at", DateTime(timezone=True), nullable=False, server_default=func.now()),
    Column("expires_at", DateTime(timezone=True), nullable=False),
    Column("revoked_at", DateTime(timezone=True), nullable=True),
)
