"""千百度女鞋工厂选项来自中台供应商管理，只读。"""

from sqlalchemy import text
from sqlalchemy.orm import Session

from jinbankuai.domain.pinyin_search import matches_pinyin


BRAND = "cbanner_womens"
_BASE = "from public.suppliers where brand = :brand and nullif(btrim(name), '') is not null"
_TEXT_MATCH = "name ilike :pattern escape '!' or factory_code ilike :pattern escape '!'"


def _option(row) -> dict:
    return {
        "id": str(row["id"]),
        "name": row["name"].strip(),
        "factory_code": (row["factory_code"] or "").strip() or None,
    }


def search(db: Session, *, q: str | None, page: int, page_size: int) -> tuple[list[dict], int]:
    needle = (q or "").strip()
    pattern = "%" + needle.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%"
    params = {"brand": BRAND, "needle": needle, "pattern": pattern,
              "limit": page_size, "offset": (page - 1) * page_size}
    matches = [_TEXT_MATCH]
    phonetic = "".join(needle.split()).lower()
    if phonetic.isascii() and phonetic.isalnum() and not phonetic.isdecimal():
        names = db.scalars(text(f"select distinct name {_BASE}"), {"brand": BRAND})
        phonetic_names = [name for name in names if matches_pinyin(name, phonetic, include_ascii=True)]
        if phonetic_names:
            matches.append("name = any(cast(:phonetic_names as text[]))")
            params["phonetic_names"] = phonetic_names

    filtered = _BASE
    if needle:
        filtered += f" and ({' or '.join(matches)})"
    total = db.scalar(text(f"select count(*) {filtered}"), params)
    rows = db.execute(text(
        f"""select id, name, factory_code {filtered}
        order by case when lower(btrim(factory_code)) = lower(:needle) then 0
                      when lower(btrim(name)) = lower(:needle) then 1
                      when {_TEXT_MATCH} then 2 else 3 end,
                 name, id
        limit :limit offset :offset"""
    ), params).mappings()
    return [_option(row) for row in rows], int(total or 0)


def get(db: Session, supplier_id: str) -> dict | None:
    if not supplier_id.isascii() or not supplier_id.isdecimal() or len(supplier_id) > 19:
        return None
    key = int(supplier_id)
    if key <= 0 or key > 2**63 - 1 or str(key) != supplier_id:
        return None
    row = db.execute(text(f"select id, name, factory_code {_BASE} and id = :id"),
                     {"brand": BRAND, "id": key}).mappings().one_or_none()
    return _option(row) if row else None
