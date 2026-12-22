"""Group edits and membership changes share the account transaction."""

from collections import defaultdict

from sqlalchemy import delete, func, insert, select, update

from domain.auth_schema import AUTH_ACCESS_GROUP_TABLE as groups, AUTH_GROUP_MEMBER_TABLE as members


def groups_for(connection, user_ids):
    result = defaultdict(list)
    if user_ids:
        rows = connection.execute(
            select(members.c.user_id, groups.c.id, groups.c.settings)
            .select_from(members.join(groups))
            .where(members.c.user_id.in_(user_ids)).order_by(groups.c.id)
        ).mappings()
        for row in rows:
            result[row["user_id"]].append(row)
    return result


def replace_memberships(connection, user_id, ids):
    ids = sorted(set(ids))
    if ids:
        found = connection.execute(select(groups.c.id).where(groups.c.id.in_(ids))
                                   .order_by(groups.c.id).with_for_update()).scalars().all()
        if found != ids:
            raise ValueError("所选分组不存在，请刷新后重试")
    connection.execute(delete(members).where(members.c.user_id == user_id))
    if ids:
        connection.execute(insert(members), [{"user_id": user_id, "group_id": gid} for gid in ids])


class AccessGroups:
    def list_access_groups(self):
        count = (select(func.count()).select_from(members).where(members.c.group_id == groups.c.id)
                 .scalar_subquery().label("member_count"))
        with self.engine.connect() as connection:
            rows = connection.execute(select(groups, count).order_by(groups.c.name, groups.c.id)).mappings()
            return [dict(row) for row in rows]

    def save_access_group(self, name, settings, *, group_id=None, version=None):
        with self.engine.begin() as connection:
            before = {}
            if group_id is None:
                statement = insert(groups).values(name=name, settings=settings)
            else:
                before = connection.execute(select(groups).where(groups.c.id == group_id)
                                            .with_for_update()).mappings().first()
                if not before or before["version"] != version:
                    raise ValueError("分组已变更，请刷新后重试")
                statement = update(groups).where(groups.c.id == group_id).values(
                    name=name, settings=settings, version=version + 1,
                )
            row = connection.execute(statement.returning(groups)).mappings().one()
            return dict(before), dict(row)

    def delete_access_group(self, group_id, version):
        with self.engine.begin() as connection:
            row = connection.execute(select(groups).where(groups.c.id == group_id)
                                     .with_for_update()).mappings().first()
            if not row or row["version"] != version:
                raise ValueError("分组已变更，请刷新后重试")
            if connection.execute(select(members.c.user_id).where(members.c.group_id == group_id).limit(1)).first():
                raise ValueError("请先移出分组内的用户，再删除分组")
            connection.execute(delete(groups).where(groups.c.id == group_id))
            return dict(row)
