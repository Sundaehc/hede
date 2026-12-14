"""Search synced contacts and remove former employees from assignments."""

from sqlalchemy import Text, cast, delete, func, or_, select
from sqlalchemy.dialects.postgresql import ARRAY, JSONB

from jinbankuai.domain.pinyin_search import matches_pinyin
from jinbankuai.storage.models import JbkDepartment, JbkPerson, JbkPersonJobTitle, JbkStepOwner, JbkStyle, JbkTask


def _department_match(query: str):
    department = JbkDepartment
    departments = select(department.open_department_id).where(
        department.name.icontains(query, autoescape=True)
    ).cte("matching_departments", recursive=True)
    # Keep one row per department and stop revisiting IDs if synced parent links form a cycle.
    departments = departments.union(
        select(department.open_department_id)
        .join(departments, department.parent_open_department_id == departments.c.open_department_id)
    )
    department_id = departments.c.open_department_id
    return select(department_id).where(
        or_(JbkPerson.primary_department_id == department_id,
            func.jsonb_exists(cast(JbkPerson.department_ids, JSONB), department_id))
    ).correlate(JbkPerson).exists()


def keyword_match(db, query: str, *person_filters):
    """Match names, job titles or one of a person's departments, including its ancestors."""
    matches = [
        JbkPerson.name.icontains(query, autoescape=True),
        JbkPersonJobTitle.job_title.icontains(query, autoescape=True),
        _department_match(query),
    ]
    phonetic = "".join(query.split()).lower()
    if phonetic.isascii() and phonetic.isalpha():
        names = db.scalars(select(JbkPerson.name).where(
            *person_filters, JbkPerson.name.is_not(None),
        ).distinct())
        phonetic_names = [name for name in names if matches_pinyin(name, phonetic)]
        if phonetic_names:
            matches.append(JbkPerson.name.in_(phonetic_names))
    return or_(*matches)


def known_accounts(db) -> dict[str, str | None]:
    """Include older assignments whose Feishu IDs are absent from the directory."""
    accounts = dict(db.execute(select(JbkPerson.open_id, JbkPerson.name)).all())
    for open_id, name in db.execute(select(JbkStepOwner.open_id, JbkStepOwner.person_name).distinct()):
        accounts.setdefault(open_id, name)
    for model in (JbkTask, JbkStyle):
        for owners in db.scalars(select(model.owners).where(model.owners.is_not(None))):
            for owner in owners or []:
                if isinstance(owner, dict) and str(owner.get("id") or "").startswith("ou_"):
                    accounts.setdefault(owner["id"], owner.get("name"))
    return {open_id: name for open_id, name in accounts.items() if open_id.startswith("ou_")}


def _remove_assignment_people(db, model, open_ids, legacy_names) -> int:
    conditions = [cast(model.owners, JSONB).contains([{"id": open_id}]) for open_id in open_ids]
    if legacy_names:
        labels = cast(func.string_to_array(model.owner, "、"), ARRAY(Text))
        conditions.append(labels.overlap(sorted(legacy_names)))
    rows = db.scalars(select(model).where(or_(*conditions)).order_by(model.id).with_for_update())
    changed = 0
    for row in rows:
        kept, removed_names = [], set(legacy_names)
        for person in row.owners or []:
            if isinstance(person, dict) and (
                person.get("id") in open_ids or (not person.get("id") and person.get("name") in legacy_names)
            ):
                removed_names.add(person.get("name"))
            else:
                kept.append(person)
        removed_names.difference_update(person.get("name") for person in kept if isinstance(person, dict))
        label = "、".join(name for name in (row.owner or "").split("、") if name.strip() not in removed_names) or None
        if kept != (row.owners or []) or label != row.owner:
            row.owners, row.owner = kept, label
            changed += 1
    return changed


def remove_departed_contacts(db, departed: dict[str, str | None]) -> dict[str, int]:
    """Remove confirmed IDs and their assignments while retaining workflow and audit facts."""
    result = {"people": 0, "owner_settings": 0, "tasks": 0, "styles": 0}
    if not departed:
        return result
    open_ids = sorted(departed)
    # Serialize with edits that validate the selected contact before saving.
    db.execute(select(JbkPerson.open_id).where(JbkPerson.open_id.in_(open_ids))
               .order_by(JbkPerson.open_id).with_for_update()).all()
    legacy_names = {name for name in departed.values() if name}
    if legacy_names:
        legacy_names.difference_update(db.scalars(select(JbkPerson.name).where(
            JbkPerson.name.in_(legacy_names), JbkPerson.open_id.not_in(open_ids),
        )))
    result["owner_settings"] = db.execute(delete(JbkStepOwner).where(JbkStepOwner.open_id.in_(open_ids))).rowcount
    result["styles"] = _remove_assignment_people(db, JbkStyle, open_ids, legacy_names)
    result["tasks"] = _remove_assignment_people(db, JbkTask, open_ids, legacy_names)
    result["people"] = db.execute(delete(JbkPerson).where(JbkPerson.open_id.in_(open_ids))).rowcount
    return result
