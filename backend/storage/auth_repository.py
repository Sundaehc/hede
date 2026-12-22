from __future__ import annotations

import hashlib
import secrets
from collections.abc import Mapping
from datetime import datetime, timedelta, timezone

from sqlalchemy import and_, create_engine, delete, func, insert, select, text, update
from sqlalchemy.exc import IntegrityError
from domain.access_policy import resolve_access
from storage.access_groups import AccessGroups, groups_for, replace_memberships
from domain.auth_schema import (
    AUTH_DEPARTMENT_TABLE,
    AUTH_FEISHU_ATTEMPTS,
    AUTH_FEISHU_BINDINGS,
    AUTH_PAGE_ACCESS_TABLE,
    AUTH_PINNED_PAGE_TAB_TABLE,
    AUTH_ROLE_TABLE,
    AUTH_SESSION_TABLE,
    AUTH_USER_TABLE,
    METADATA,
)


SESSION_COOKIE_NAME = "hede_session"
SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60
SESSION_ACTIVITY_INTERVAL = timedelta(minutes=1)

DEPARTMENTS = [
    {"code": "财务部", "name": "财务部"},
    {"code": "商品部", "name": "商品部"},
    {"code": "运营部", "name": "运营部"},
    {"code": "开发部", "name": "开发部"},
    {"code": "美工部", "name": "美工部"},
    {"code": "客服部", "name": "客服部"},
]

LEGACY_DEPARTMENT_CODE_MAP = {
    "finance": "财务部",
    "product": "商品部",
    "operation": "运营部",
    "design": "美工部",
    "财务组": "财务部",
    "商品组": "商品部",
    "运营组": "运营部",
}

DEFAULT_ROLE_BY_DEPARTMENT = {
    "财务部": "finance_user",
    "商品部": "product_user",
    "运营部": "operation_user",
    "开发部": "developer_user",
    "美工部": "design_viewer",
    "客服部": "customer_service_viewer",
}

DEFAULT_ROLES = [
    {
        "code": "super_admin",
        "name": "超级管理员",
        "department_code": None,
        "description": "系统全部权限",
        "permissions": "*",
    },
    {
        "code": "finance_user",
        "name": "财务组",
        "department_code": "财务部",
        "description": "系统管理之外的全部业务权限",
        "permissions": "product.view,product.edit,product.manage,product.import,product.export,product.price_export,fine_table.view,fine_table.export,inventory.view,inventory.manage,inventory.export,purchase.view,purchase.manage,purchase.import,purchase.export,supplier.create,supplier.manage,jinbankuai.view,jinbankuai.manage",
    },
    {
        "code": "product_user",
        "name": "商品组",
        "department_code": "商品部",
        "description": "维护商品档案和采购单，可新增、编辑和删除供应商，允许精细表导出",
        "permissions": "product.view,product.manage,product.import,product.export,fine_table.view,fine_table.export,purchase.view,purchase.manage,purchase.import,purchase.export,inventory.view,supplier.create,supplier.manage",
    },
    {
        "code": "operation_user",
        "name": "运营组",
        "department_code": "运营部",
        "description": "维护商品档案，查看和导出商品档案、精细表及采购单",
        "permissions": "product.view,product.manage,product.import,product.export,fine_table.view,fine_table.export,purchase.view,purchase.manage,purchase.import,purchase.export",
    },
    {
        "code": "developer_user",
        "name": "开发部",
        "department_code": "开发部",
        "description": "业务全部权限，不含用户管理",
        "permissions": "product.view,product.manage,product.import,product.export,fine_table.view,fine_table.export,inventory.view,inventory.manage,inventory.export,purchase.view,purchase.manage,purchase.import,purchase.export",
    },
    {
        "code": "design_viewer",
        "name": "美工部只读",
        "department_code": "美工部",
        "description": "只允许查看商品信息档案",
        "permissions": "product.view",
    },
    {
        "code": "customer_service_viewer",
        "name": "客服部只读",
        "department_code": "客服部",
        "description": "只允许查看商品信息档案",
        "permissions": "product.view",
    },
]


def hash_password_md5(password: str) -> str:
    return hashlib.md5(password.encode("utf-8")).hexdigest()


def hash_session_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _split_permissions(value: object) -> list[str]:
    if value is None:
        return []
    text = str(value).strip()
    if not text:
        return []
    if text == "*":
        return ["*"]
    return [item.strip() for item in text.split(",") if item.strip()]


def normalize_department_code(value: object) -> str:
    code = str(value or "").strip()
    return LEGACY_DEPARTMENT_CODE_MAP.get(code, code)


def validate_department_code(value: object) -> str:
    code = normalize_department_code(value)
    if code not in DEFAULT_ROLE_BY_DEPARTMENT:
        raise ValueError(f"unknown department_code: {code}")
    return code


def _user_profile_statement(source=AUTH_USER_TABLE):
    user = AUTH_USER_TABLE.c
    role = AUTH_ROLE_TABLE.c
    department = AUTH_DEPARTMENT_TABLE.c
    return select(
        user.id, user.username, user.display_name, user.department_code, user.role_code,
        user.status, user.created_at, user.updated_at, user.last_login_at,
        role.name.label("role_name"), role.permissions, department.name.label("department_name"),
        AUTH_PAGE_ACCESS_TABLE.c.settings.label("page_access"),
    ).select_from(
        source.outerjoin(AUTH_ROLE_TABLE, user.role_code == role.code)
        .outerjoin(AUTH_DEPARTMENT_TABLE, user.department_code == department.code)
        .outerjoin(AUTH_PAGE_ACCESS_TABLE, AUTH_PAGE_ACCESS_TABLE.c.user_id == user.id)
    )


def _serialize_users(connection, rows):
    rows = list(rows)
    memberships = groups_for(connection, [row["id"] for row in rows if row["role_code"] != "super_admin"])
    return [_serialize_user(row, memberships[row["id"]]) for row in rows]


def _serialize_user(user: Mapping[str, object], groups) -> dict[str, object]:
    role_code = str(user.get("role_code") or "")
    department_name = user.get("department_name")
    return {
        "id": user["id"],
        "username": user["username"],
        "display_name": user["display_name"],
        "department_code": user["department_code"],
        "department_name": user["department_code"] if department_name is None else department_name,
        "role_code": role_code,
        "role_name": user.get("role_name") or role_code,
        "status": user["status"],
        "permissions": _split_permissions(user.get("permissions")),
        **resolve_access(user.get("page_access") or {}, groups, super_admin=role_code == "super_admin"),
        "created_at": user.get("created_at"),
        "updated_at": user.get("updated_at"),
        "last_login_at": user.get("last_login_at"),
    }


class AuthRepository(AccessGroups):
    def __init__(self, database_url: str):
        self.engine = create_engine(database_url, future=True)

    def create_tables(self) -> None:
        METADATA.create_all(self.engine)
        if self.engine.dialect.name == "postgresql":
            with self.engine.begin() as connection:
                connection.exec_driver_sql("SET LOCAL lock_timeout = '5s'")
                connection.exec_driver_sql("ALTER TABLE auth_feishu_bindings ADD COLUMN IF NOT EXISTS avatar_url TEXT")
        self.seed_defaults()
        self.ensure_constraints()

    def seed_defaults(self) -> None:
        with self.engine.begin() as connection:
            for old_code, new_code in LEGACY_DEPARTMENT_CODE_MAP.items():
                if old_code == new_code:
                    continue
                connection.execute(
                    update(AUTH_USER_TABLE)
                    .where(AUTH_USER_TABLE.c.department_code == old_code)
                    .values(department_code=new_code)
                )
                connection.execute(
                    update(AUTH_ROLE_TABLE)
                    .where(AUTH_ROLE_TABLE.c.department_code == old_code)
                    .values(department_code=new_code)
                )
                old_department = connection.execute(
                    select(AUTH_DEPARTMENT_TABLE.c.id).where(AUTH_DEPARTMENT_TABLE.c.code == old_code)
                ).first()
                new_department = connection.execute(
                    select(AUTH_DEPARTMENT_TABLE.c.id).where(AUTH_DEPARTMENT_TABLE.c.code == new_code)
                ).first()
                if old_department is not None and new_department is None:
                    connection.execute(
                        update(AUTH_DEPARTMENT_TABLE)
                        .where(AUTH_DEPARTMENT_TABLE.c.code == old_code)
                        .values(code=new_code, name=new_code)
                    )
                elif old_department is not None:
                    connection.execute(delete(AUTH_DEPARTMENT_TABLE).where(AUTH_DEPARTMENT_TABLE.c.code == old_code))

            for department in DEPARTMENTS:
                existing = connection.execute(
                    select(AUTH_DEPARTMENT_TABLE.c.id).where(AUTH_DEPARTMENT_TABLE.c.code == department["code"])
                ).first()
                if existing is None:
                    connection.execute(insert(AUTH_DEPARTMENT_TABLE).values(**department))
                else:
                    connection.execute(
                        update(AUTH_DEPARTMENT_TABLE)
                        .where(AUTH_DEPARTMENT_TABLE.c.code == department["code"])
                        .values(name=department["name"])
                    )

            for role in DEFAULT_ROLES:
                existing = connection.execute(
                    select(AUTH_ROLE_TABLE.c.id).where(AUTH_ROLE_TABLE.c.code == role["code"])
                ).first()
                if existing is None:
                    connection.execute(insert(AUTH_ROLE_TABLE).values(**role))
                else:
                    connection.execute(
                        update(AUTH_ROLE_TABLE)
                        .where(AUTH_ROLE_TABLE.c.code == role["code"])
                        .values(
                            name=role["name"],
                            department_code=role["department_code"],
                            description=role["description"],
                            permissions=role["permissions"],
                        )
                    )

    def ensure_constraints(self) -> None:
        with self.engine.begin() as connection:
            connection.execute(
                text(
                    """
                    DELETE FROM auth_sessions AS s
                    WHERE NOT EXISTS (
                        SELECT 1
                        FROM auth_users AS u
                        WHERE u.id = s.user_id
                    )
                    """
                )
            )
            connection.execute(
                text(
                    """
                    DO $$
                    BEGIN
                        IF NOT EXISTS (
                            SELECT 1
                            FROM pg_constraint
                            WHERE conname = 'fk_auth_roles_department_code'
                        ) THEN
                            ALTER TABLE auth_roles
                            ADD CONSTRAINT fk_auth_roles_department_code
                            FOREIGN KEY (department_code)
                            REFERENCES auth_departments (code)
                            ON UPDATE CASCADE;
                        END IF;
                    END $$;
                    """
                )
            )
            connection.execute(
                text(
                    """
                    DO $$
                    BEGIN
                        IF NOT EXISTS (
                            SELECT 1
                            FROM pg_constraint
                            WHERE conname = 'fk_auth_users_department_code'
                        ) THEN
                            ALTER TABLE auth_users
                            ADD CONSTRAINT fk_auth_users_department_code
                            FOREIGN KEY (department_code)
                            REFERENCES auth_departments (code)
                            ON UPDATE CASCADE;
                        END IF;
                    END $$;
                    """
                )
            )
            connection.execute(
                text(
                    """
                    DO $$
                    BEGIN
                        IF NOT EXISTS (
                            SELECT 1
                            FROM pg_constraint
                            WHERE conname = 'fk_auth_users_role_code'
                        ) THEN
                            ALTER TABLE auth_users
                            ADD CONSTRAINT fk_auth_users_role_code
                            FOREIGN KEY (role_code)
                            REFERENCES auth_roles (code)
                            ON UPDATE CASCADE;
                        END IF;
                    END $$;
                    """
                )
            )
            connection.execute(
                text(
                    """
                    DO $$
                    BEGIN
                        IF NOT EXISTS (
                            SELECT 1
                            FROM pg_constraint
                            WHERE conname = 'fk_auth_sessions_user_id'
                        ) THEN
                            ALTER TABLE auth_sessions
                            ADD CONSTRAINT fk_auth_sessions_user_id
                            FOREIGN KEY (user_id)
                            REFERENCES auth_users (id)
                            ON DELETE CASCADE;
                        END IF;
                    END $$;
                    """
                )
            )

    def has_users(self) -> bool:
        with self.engine.connect() as connection:
            return connection.execute(select(select(AUTH_USER_TABLE.c.id).exists())).scalar_one()

    def list_departments(self) -> list[dict[str, object]]:
        with self.engine.connect() as connection:
            return [dict(row) for row in connection.execute(select(AUTH_DEPARTMENT_TABLE).order_by(AUTH_DEPARTMENT_TABLE.c.id)).mappings()]

    def list_roles(self) -> list[dict[str, object]]:
        with self.engine.connect() as connection:
            rows = [dict(row) for row in connection.execute(select(AUTH_ROLE_TABLE).order_by(AUTH_ROLE_TABLE.c.id)).mappings()]
        for row in rows:
            row["permissions"] = _split_permissions(row.get("permissions"))
        return rows

    def create_user(
        self,
        payload: Mapping[str, object],
        *,
        first_user_is_admin: bool = True,
        page_access: Mapping[str, str] | None = None,
    ) -> dict[str, object]:
        username = str(payload.get("username") or "").strip()
        password = str(payload.get("password") or "")
        display_name = str(payload.get("display_name") or username).strip()
        department_code = validate_department_code(payload.get("department_code"))
        if not username or not password or not department_code:
            raise ValueError("username, password and department_code are required")

        role_code = str(payload.get("role_code") or "").strip()
        if first_user_is_admin and not self.has_users():
            role_code = "super_admin"
        if not role_code:
            role_code = DEFAULT_ROLE_BY_DEPARTMENT.get(department_code, "operation_user")
        if (page_access or payload.get("group_ids")) and role_code == "super_admin":
            raise ValueError("超级管理员拥有全部页面权限")

        record = {
            "username": username,
            "password_hash": hash_password_md5(password),
            "display_name": display_name,
            "department_code": department_code,
            "role_code": role_code,
            "status": str(payload.get("status") or "active"),
        }

        with self.engine.begin() as connection:
            user_id = connection.execute(
                insert(AUTH_USER_TABLE).values(**record).returning(AUTH_USER_TABLE.c.id)
            ).scalar_one()
            if page_access:
                connection.execute(insert(AUTH_PAGE_ACCESS_TABLE).values(user_id=user_id, settings=dict(page_access)))
            if payload.get("group_ids"):
                replace_memberships(connection, user_id, payload["group_ids"])
            profile = connection.execute(_user_profile_statement().where(AUTH_USER_TABLE.c.id == user_id)).mappings().one()
            return _serialize_users(connection, [profile])[0]

    def authenticate(self, username: str, password: str) -> dict[str, object] | None:
        normalized_username = username.strip()
        normalized_password = password.strip()
        with self.engine.begin() as connection:
            row = connection.execute(
                select(AUTH_USER_TABLE).where(AUTH_USER_TABLE.c.username == normalized_username)
            ).mappings().first()
            if row is None:
                return None
            item = dict(row)
            if item.get("status") != "active":
                return None
            if item.get("password_hash") != hash_password_md5(normalized_password):
                return None
            connection.execute(
                update(AUTH_USER_TABLE)
                .where(AUTH_USER_TABLE.c.id == item["id"])
                .values(last_login_at=datetime.now(timezone.utc))
            )
        return self._user_with_permissions(item)

    def create_session(self, user_id: int, *, ip_address: str | None = None,
                       user_agent: str | None = None) -> tuple[str, datetime] | None:
        users = AUTH_USER_TABLE.c
        with self.engine.begin() as connection:
            if connection.scalar(
                select(users.id).where(users.id == user_id, users.status == "active").with_for_update()
            ) is None:
                return None
            return self._create_session_on(connection, user_id, ip_address=ip_address, user_agent=user_agent)

    @staticmethod
    def _create_session_on(connection, user_id: int, *, ip_address: str | None, user_agent: str | None) -> tuple[str, datetime]:
        token = secrets.token_urlsafe(32)
        expires_at = datetime.now(timezone.utc) + timedelta(seconds=SESSION_MAX_AGE_SECONDS)
        connection.execute(
            insert(AUTH_SESSION_TABLE).values(
                user_id=user_id,
                token_hash=hash_session_token(token),
                expires_at=expires_at,
                ip_address=ip_address,
                user_agent=user_agent,
            )
        )
        return token, expires_at

    def confirm_password(self, user_id: int, password: str) -> bool:
        users = AUTH_USER_TABLE.c
        with self.engine.connect() as connection:
            stored = connection.execute(select(users.password_hash).where(
                users.id == user_id, users.status == "active",
            )).scalar_one_or_none()
        return stored is not None and secrets.compare_digest(stored, hash_password_md5(password.strip()))

    def has_recent_session(self, user_id: int, session_token: str, *, max_age: timedelta) -> bool:
        sessions = AUTH_SESSION_TABLE.c
        now = datetime.now(timezone.utc)
        with self.engine.connect() as connection:
            return connection.scalar(select(sessions.id).where(
                sessions.user_id == user_id,
                sessions.token_hash == hash_session_token(session_token),
                sessions.revoked_at.is_(None),
                sessions.expires_at > now,
                sessions.created_at >= now - max_age,
            )) is not None

    def create_feishu_attempt(self, state, browser_secret, app_id, mode, user_id, session_token):
        attempts = AUTH_FEISHU_ATTEMPTS
        now = datetime.now(timezone.utc)
        with self.engine.begin() as connection:
            connection.execute(delete(attempts).where(attempts.c.expires_at <= now))
            connection.execute(insert(attempts).values(
                state_hash=hash_session_token(state), browser_hash=hash_session_token(browser_secret),
                app_id=app_id, mode=mode, user_id=user_id,
                session_hash=hash_session_token(session_token) if session_token else None,
                expires_at=now + timedelta(minutes=10),
            ))

    def take_feishu_attempt(self, state, browser_secret, app_id):
        attempts = AUTH_FEISHU_ATTEMPTS
        with self.engine.begin() as connection:
            return connection.execute(delete(attempts).where(
                attempts.c.state_hash == hash_session_token(state),
                attempts.c.browser_hash == hash_session_token(browser_secret),
                attempts.c.app_id == app_id,
                attempts.c.expires_at > datetime.now(timezone.utc),
            ).returning(attempts.c.mode, attempts.c.user_id, attempts.c.session_hash)).mappings().one_or_none()

    def feishu_open_id(self, app_id: str, tenant_key: str, user_id: int) -> str | None:
        binding = AUTH_FEISHU_BINDINGS.c
        with self.engine.connect() as connection:
            return connection.execute(select(binding.open_id).where(
                binding.app_id == app_id, binding.tenant_key == tenant_key, binding.user_id == user_id,
            )).scalar_one_or_none()

    def active_feishu_open_ids(self, app_id: str, tenant_key: str, user_ids: set[int]) -> dict[int, str]:
        if not user_ids:
            return {}
        binding, user = AUTH_FEISHU_BINDINGS.c, AUTH_USER_TABLE.c
        with self.engine.connect() as connection:
            rows = connection.execute(select(binding.user_id, binding.open_id)
                .join(AUTH_USER_TABLE, user.id == binding.user_id)
                .where(binding.app_id == app_id, binding.tenant_key == tenant_key,
                       binding.user_id.in_(user_ids), user.status == "active"))
            return {row.user_id: row.open_id for row in rows}

    def feishu_binding_profile(self, app_id: str, tenant_key: str, user_id: int) -> dict[str, object]:
        binding = AUTH_FEISHU_BINDINGS.c
        with self.engine.connect() as connection:
            row = connection.execute(select(binding.avatar_url).where(
                binding.app_id == app_id, binding.tenant_key == tenant_key, binding.user_id == user_id,
            )).one_or_none()
        return {"feishu_bound": row is not None, "avatar_url": row.avatar_url if row is not None else None}

    def bind_feishu(self, app_id: str, tenant_key: str, open_id: str, user_id: int, session_token: str,
                    *, avatar_url: str | None = None) -> bool:
        users, sessions = AUTH_USER_TABLE.c, AUTH_SESSION_TABLE.c
        binding = AUTH_FEISHU_BINDINGS
        try:
            with self.engine.begin() as connection:
                if connection.execute(select(users.id).where(
                    users.id == user_id, users.status == "active",
                ).with_for_update()).scalar_one_or_none() is None:
                    return False
                valid_session = connection.execute(select(sessions.id).where(
                    sessions.user_id == user_id, sessions.revoked_at.is_(None),
                    sessions.token_hash == hash_session_token(session_token),
                    sessions.expires_at > datetime.now(timezone.utc),
                ).with_for_update()).scalar_one_or_none()
                if valid_session is None:
                    return False
                connection.execute(insert(binding).values(
                    app_id=app_id, tenant_key=tenant_key, open_id=open_id, user_id=user_id, avatar_url=avatar_url,
                ))
        except IntegrityError:
            # Only an identical existing binding counts as a successful retry.
            return self.feishu_open_id(app_id, tenant_key, user_id) == open_id
        return True

    def create_feishu_session(self, app_id: str, tenant_key: str, open_id: str, *, ip_address, user_agent,
                              avatar_url: str | None = None):
        table = AUTH_FEISHU_BINDINGS
        binding = table.c
        users = AUTH_USER_TABLE.c
        identity = (binding.app_id == app_id, binding.tenant_key == tenant_key, binding.open_id == open_id)
        with self.engine.begin() as connection:
            user_id = connection.execute(select(binding.user_id).where(*identity)).scalar_one_or_none()
            if user_id is None or not connection.execute(select(users.id).where(
                users.id == user_id, users.status == "active",
            ).with_for_update()).scalar_one_or_none():
                return None
            # Recheck after taking the same account lock as the admin unlink.
            matched = connection.execute(select(binding.user_id, binding.avatar_url).where(
                *identity, binding.user_id == user_id,
            )).one_or_none()
            if matched is None:
                return None
            if avatar_url and matched.avatar_url != avatar_url:
                connection.execute(update(table).where(*identity, binding.user_id == user_id).values(avatar_url=avatar_url))
            connection.execute(update(AUTH_USER_TABLE).where(users.id == user_id).values(last_login_at=datetime.now(timezone.utc)))
            return self._create_session_on(connection, user_id, ip_address=ip_address, user_agent=user_agent)

    def feishu_bound_user_ids(self, app_id: str, tenant_key: str, user_ids: list[int]) -> set[int]:
        if not user_ids:
            return set()
        binding = AUTH_FEISHU_BINDINGS.c
        with self.engine.connect() as connection:
            return set(connection.execute(select(binding.user_id).where(
                binding.app_id == app_id, binding.tenant_key == tenant_key, binding.user_id.in_(user_ids),
            )).scalars())

    def get_feishu_recipient(self, app_id: str, tenant_key: str, user_id: int):
        bindings, users, roles = AUTH_FEISHU_BINDINGS.c, AUTH_USER_TABLE.c, AUTH_ROLE_TABLE.c
        with self.engine.connect() as connection:
            row = connection.execute(select(
                users.id, users.status, users.role_code, users.department_code, roles.permissions, bindings.open_id,
                AUTH_PAGE_ACCESS_TABLE.c.settings.label("page_access"),
            ).select_from(AUTH_USER_TABLE.outerjoin(AUTH_FEISHU_BINDINGS, and_(
                bindings.user_id == users.id, bindings.app_id == app_id, bindings.tenant_key == tenant_key,
            )).outerjoin(AUTH_ROLE_TABLE, roles.code == users.role_code)
                .outerjoin(AUTH_PAGE_ACCESS_TABLE, AUTH_PAGE_ACCESS_TABLE.c.user_id == users.id))
              .where(users.id == user_id)).mappings().one_or_none()
            if not row:
                return None
            access = resolve_access(row["page_access"] or {}, groups_for(connection, [user_id])[user_id],
                                    super_admin=row["role_code"] == "super_admin")
            return {**row, **access, "permissions": _split_permissions(row["permissions"])}

    def unbind_feishu(self, app_id: str, tenant_key: str, user_id: int) -> bool:
        users, binding = AUTH_USER_TABLE.c, AUTH_FEISHU_BINDINGS.c
        sessions, attempts = AUTH_SESSION_TABLE.c, AUTH_FEISHU_ATTEMPTS.c
        with self.engine.begin() as connection:
            connection.execute(select(users.id).where(users.id == user_id).with_for_update()).scalar_one_or_none()
            removed = connection.execute(delete(AUTH_FEISHU_BINDINGS).where(
                binding.app_id == app_id, binding.tenant_key == tenant_key, binding.user_id == user_id,
            )).rowcount
            if removed:
                connection.execute(delete(AUTH_FEISHU_ATTEMPTS).where(attempts.user_id == user_id))
                connection.execute(update(AUTH_SESSION_TABLE).where(
                    sessions.user_id == user_id, sessions.revoked_at.is_(None),
                ).values(revoked_at=datetime.now(timezone.utc)))
        return bool(removed)

    def get_user_by_session(
        self, token: str | None, *, feishu_app: tuple[str, str] | None = None,
    ) -> dict[str, object] | None:
        if not token:
            return None
        now = datetime.now(timezone.utc)
        refresh_before = now - SESSION_ACTIVITY_INTERVAL
        sessions = AUTH_SESSION_TABLE
        session = sessions.c
        user = AUTH_USER_TABLE.c
        valid_session = and_(session.revoked_at.is_(None), session.expires_at > now)
        source = sessions.join(AUTH_USER_TABLE, session.user_id == user.id)
        if feishu_app is not None:
            app_id, tenant_key = feishu_app
            binding = AUTH_FEISHU_BINDINGS.c
            source = source.outerjoin(AUTH_FEISHU_BINDINGS, and_(
                binding.user_id == user.id,
                binding.app_id == app_id,
                binding.tenant_key == tenant_key,
            ))
        profile = (
            _user_profile_statement(source)
            .add_columns(session.id.label("session_id"), session.last_seen_at)
            .where(session.token_hash == hash_session_token(token), valid_session, user.status == "active")
        )
        if feishu_app is not None:
            profile = profile.add_columns(binding.user_id.is_not(None).label("feishu_bound"), binding.avatar_url)
        with self.engine.begin() as connection:
            row = connection.execute(profile).mappings().first()
            if row is None:
                return None
            last_seen = row["last_seen_at"]
            if last_seen is not None and last_seen.tzinfo is None:
                last_seen = last_seen.replace(tzinfo=timezone.utc)
            if last_seen is None or last_seen <= refresh_before:
                stale_session = select(session.id).where(
                    session.id == row["session_id"], valid_session,
                    (session.last_seen_at.is_(None) | (session.last_seen_at <= refresh_before)),
                )
                # Parallel requests can use the same session; only one needs to record activity.
                if connection.dialect.name == "postgresql":
                    stale_session = stale_session.with_for_update(skip_locked=True)
                connection.execute(
                    update(sessions).where(session.id == stale_session.scalar_subquery()).values(last_seen_at=now)
                )
            result = _serialize_users(connection, [row])[0]
        if feishu_app is not None:
            result.update(feishu_bound=row["feishu_bound"], avatar_url=row["avatar_url"])
        return result

    def revoke_session(self, token: str | None) -> None:
        if not token:
            return
        with self.engine.begin() as connection:
            connection.execute(
                update(AUTH_SESSION_TABLE)
                .where(AUTH_SESSION_TABLE.c.token_hash == hash_session_token(token))
                .values(revoked_at=datetime.now(timezone.utc))
            )

    def list_users(self) -> list[dict[str, object]]:
        with self.engine.connect() as connection:
            rows = connection.execute(_user_profile_statement().order_by(AUTH_USER_TABLE.c.id)).mappings()
            return _serialize_users(connection, rows)

    def list_stock_alert_assignees(self) -> list[dict[str, object]]:
        """Only expose assignment labels; do not load credentials or query each role separately."""
        with self.engine.connect() as connection:
            rows = connection.execute(select(
                AUTH_USER_TABLE.c.id, AUTH_USER_TABLE.c.display_name, AUTH_USER_TABLE.c.username,
                AUTH_USER_TABLE.c.department_code, AUTH_ROLE_TABLE.c.permissions,
            ).select_from(AUTH_USER_TABLE.join(AUTH_ROLE_TABLE, AUTH_USER_TABLE.c.role_code == AUTH_ROLE_TABLE.c.code))
             .where(AUTH_USER_TABLE.c.status == "active")
             .order_by(AUTH_USER_TABLE.c.display_name, AUTH_USER_TABLE.c.id)).mappings()
            return [{"id": row["id"], "name": row["display_name"] or row["username"],
                     "username": row["username"], "department": row["department_code"]} for row in rows
                    if {"*", "product.view"} & set(_split_permissions(row["permissions"]))]

    def list_users_page(
        self, *, page: int, page_size: int, name_query: str | None = None, status: str | None = None,
    ) -> dict[str, object]:
        page = max(1, int(page))
        page_size = min(max(1, int(page_size)), 100)
        table = AUTH_USER_TABLE
        normalized_name = str(name_query or "").strip()
        conditions = [table.c.display_name.icontains(normalized_name, autoescape=True)] if normalized_name else []
        with self.engine.connect() as connection:
            matching_total, active, disabled, department_count = connection.execute(
                select(
                    func.count(),
                    func.count().filter(table.c.status == "active"),
                    func.count().filter(table.c.status == "disabled"),
                    func.count(func.distinct(table.c.department_code)),
                ).select_from(table).where(*conditions)
            ).one()
            total = matching_total
            if status is not None:
                conditions.append(table.c.status == status)
                total = {"active": active, "disabled": disabled}[status]
            rows = connection.execute(
                _user_profile_statement()
                .where(*conditions)
                .order_by(table.c.created_at.desc().nulls_last(), table.c.id.desc())
                .offset((page - 1) * page_size)
                .limit(page_size)
            ).mappings()
            items = _serialize_users(connection, rows)
        return {
            "items": items,
            "total": total,
            "page": page,
            "page_size": page_size,
            "stats": {
                "total": matching_total,
                "active": active,
                "disabled": disabled,
                "department_count": department_count,
            },
        }

    def update_user(self, user_id: int, payload: Mapping[str, object]) -> dict[str, object] | None:
        values: dict[str, object] = {}
        for key in ("display_name", "department_code", "role_code", "status"):
            if key in payload and payload[key] is not None:
                values[key] = validate_department_code(payload[key]) if key == "department_code" else str(payload[key]).strip()
        password = payload.get("password")
        if password is not None and str(password):
            values["password_hash"] = hash_password_md5(str(password))
        if not values:
            return self.get_user(user_id)
        with self.engine.begin() as connection:
            row = connection.execute(
                update(AUTH_USER_TABLE)
                .where(AUTH_USER_TABLE.c.id == user_id)
                .values(**values)
                .returning(AUTH_USER_TABLE)
            ).mappings().first()
            if row is not None and values.get("role_code") == "super_admin":
                replace_memberships(connection, user_id, [])
        return None if row is None else self._user_with_permissions(dict(row))

    def get_user(self, user_id: int) -> dict[str, object] | None:
        with self.engine.connect() as connection:
            row = connection.execute(_user_profile_statement().where(AUTH_USER_TABLE.c.id == user_id)).mappings().first()
            return None if row is None else _serialize_users(connection, [row])[0]

    def update_user_page_access(
        self, user_id: int, settings: dict[str, str], expected: dict[str, str],
        *, group_ids=None, expected_group_ids=None,
    ) -> tuple[dict[str, str], dict[str, object]] | None:
        users, page_access = AUTH_USER_TABLE, AUTH_PAGE_ACCESS_TABLE
        with self.engine.begin() as connection:
            target = connection.execute(
                select(users.c.role_code).where(users.c.id == user_id).with_for_update()
            ).scalar_one_or_none()
            if target is None:
                return None
            if target == "super_admin":
                raise PermissionError("超级管理员拥有全部页面权限")
            stored = connection.execute(select(page_access.c.settings).where(page_access.c.user_id == user_id)).scalar_one_or_none()
            before = stored or {}
            if before != expected:
                raise ValueError("页面权限已被修改，请重新打开后再保存")
            if group_ids is not None:
                current = [g["id"] for g in groups_for(connection, [user_id])[user_id]]
                if current != sorted(set(expected_group_ids or [])):
                    raise ValueError("用户分组已被修改，请重新打开后再保存")
                if current != sorted(set(group_ids)):
                    replace_memberships(connection, user_id, group_ids)
            if before != settings:
                if stored is None:
                    connection.execute(insert(page_access).values(user_id=user_id, settings=settings))
                else:
                    connection.execute(update(page_access).where(page_access.c.user_id == user_id).values(settings=settings))
            profile = connection.execute(_user_profile_statement().where(users.c.id == user_id)).mappings().one()
            return before, _serialize_users(connection, [profile])[0]

    def list_pinned_page_tabs(self, user_id: int) -> list[str]:
        table = AUTH_PINNED_PAGE_TAB_TABLE
        with self.engine.connect() as connection:
            return list(connection.execute(
                select(table.c.page_path)
                .where(table.c.user_id == user_id)
                .order_by(table.c.created_at, table.c.page_path)
            ).scalars())

    def pin_page_tab(self, user_id: int, page_path: str) -> list[str]:
        table = AUTH_PINNED_PAGE_TAB_TABLE
        if self.engine.dialect.name == "postgresql":
            from sqlalchemy.dialects.postgresql import insert as dialect_insert
        else:
            from sqlalchemy.dialects.sqlite import insert as dialect_insert
        with self.engine.begin() as connection:
            connection.execute(
                dialect_insert(table).values(user_id=user_id, page_path=page_path)
                .on_conflict_do_nothing(index_elements=[table.c.user_id, table.c.page_path])
            )
        return self.list_pinned_page_tabs(user_id)

    def unpin_page_tab(self, user_id: int, page_path: str) -> list[str]:
        table = AUTH_PINNED_PAGE_TAB_TABLE
        with self.engine.begin() as connection:
            connection.execute(delete(table).where(table.c.user_id == user_id, table.c.page_path == page_path))
        return self.list_pinned_page_tabs(user_id)

    def _user_with_permissions(self, user: dict[str, object]) -> dict[str, object]:
        return self.get_user(int(user["id"]))
