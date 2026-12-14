"""商品档案取数：优先正式女鞋商品档案，旧gj快照仅作资料补充来源。

2026-11-23：正式来源是 public.cbanner_womens_products，与商品导入模板一致；
无正式档案时保留gj历史资料预览，但不把旧资料命中算作正式建档完成。

能带出的字段：
  工厂货号  factory_sku（旧资料为factory_code）
  材质      鞋面/内里/大底/鞋垫 四段拼
  工厂      supplier_name（旧资料为primary_supplier）
  品牌      brand
  品名      product_name

成本不经此预填接口覆盖；自动核验仅从明确的cost_price补空。

匹配方式：款号是 R6163175D，商品档案的 goods_code 是 R6163175D06（款号+颜色码），
按前缀匹配；一个款多个颜色多个工厂货号时，用「、」连起来（跟 inner_no 的写法一致）。
"""

from sqlalchemy import text
from sqlalchemy.orm import Session

from jinbankuai.storage.db import get_engine

SCHEMA = "public"
TABLE = "gj_merged_product_info"

# 材质四段拼成一句，跟飞书主档的写法对齐
MATERIAL_PARTS = ("upper_material", "lining_material", "outsole_material", "insole_material")
MATERIAL_LABEL = {
    "upper_material": "鞋面",
    "lining_material": "内里",
    "outsole_material": "大底",
    "insole_material": "鞋垫",
}


def _match_rows(style_no: str, limit: int = 200) -> list[dict]:
    """按款号前缀在商品档案里找货。库大（961 万行），只取需要的列。

    同一货号在档案里有多行（不同工作簿/日期），按 updated_at 取最新的一行。
    """
    style_no = (style_no or "").strip()
    if not style_no:
        return []
    sql = text(
        f"""
        select distinct on (goods_code)
               goods_code, goods_full_name, product_name, factory_code, brand,
               primary_supplier, upper_material, lining_material,
               outsole_material, insole_material, launch_date
        from {SCHEMA}.{TABLE}
        where goods_code like :pat
        order by goods_code, updated_at desc nulls last
        limit :lim
        """
    )
    with get_engine().connect() as c:
        rows = c.execute(sql, {"pat": f"{style_no}%", "lim": limit}).mappings().all()
    # 只认真正的这款：goods_code 去掉颜色码后正好等于款号
    # 段长按款号长度卡，避免 R616 把 R6163 的货也带进来
    exact = []
    for r in rows:
        code = (r["goods_code"] or "").strip()
        if not code.startswith(style_no):
            continue
        tail = code[len(style_no):]
        # 尾部最多两位颜色/尺码码
        if len(tail) <= 2 and tail.isalnum():
            exact.append(dict(r))
    return exact


def _join(values: list[str]) -> str | None:
    uniq: list[str] = []
    for v in values:
        v = (v or "").strip()
        if v and v not in uniq:
            uniq.append(v)
    return "、".join(uniq) if uniq else None


def _material(rows: list[dict]) -> str | None:
    """四段材质取覆盖最全的那一组的组合，写成一整句。"""
    best = None
    for r in rows:
        parts = []
        for key in MATERIAL_PARTS:
            v = (r.get(key) or "").strip()
            if v:
                parts.append(f"{MATERIAL_LABEL[key]}{v}")
        if parts and (best is None or len(parts) > len(best)):
            best = parts
    return "，".join(best) if best else None


def lookup(style_no: str, *, db: Session | None = None) -> dict:
    """查商品档案，返回能带出的字段和匹配情况。"""
    if db is None:
        with Session(get_engine()) as session:
            return lookup(style_no, db=session)
    from jinbankuai.storage.archive_observation import read_archive_fact
    fact = read_archive_fact(db, style_no)
    if fact is not None:
        rows = fact["records"]
        return {
            "style_no": style_no, "found": True, "matched_count": fact["matched_count"],
            "factory_no": _join([r.get("factory_sku") for r in rows]), "material": _material(rows),
            "factory": _join([r.get("supplier_name") for r in rows]), "brand": "千百度女鞋",
            "product_name": _join([r.get("product_name") for r in rows]),
            "goods_codes": [r["sku"] for r in rows][:20], "source": fact["source"], "note": None,
        }
    rows = _match_rows(style_no)
    if not rows:
        return {
            "style_no": style_no,
            "found": False,
            "matched_count": 0,
            "factory_no": None,
            "material": None,
            "factory": None,
            "brand": None,
            "product_name": None,
            "goods_codes": [],
            "source": None,
            "note": "商品档案里没有这个款号的货",
        }
    return {
        "style_no": style_no,
        "found": True,
        "matched_count": len(rows),
        "factory_no": _join([r.get("factory_code") for r in rows]),
        "material": _material(rows),
        "factory": _join([r.get("primary_supplier") for r in rows]),
        "brand": _join([r.get("brand") for r in rows]),
        "product_name": _join([r.get("product_name") for r in rows]),
        "goods_codes": [r["goods_code"] for r in rows][:20],
        "source": "public.gj_merged_product_info",
        "note": "仅旧商品资料快照命中，不作为正式建档完成依据",
    }


def sync_one(db: Session, style) -> dict:
    """把商品档案的值写回款表。

    返回哪些字段被改了。已经填过的值不覆盖——商品档案是资料源，不是最终裁决，
    建档人手工改过的要留住。
    """
    data = lookup(style.style_no, db=db)
    if not data["found"]:
        return {"style_no": style.style_no, "updated": [], "found": False}

    updated: list[str] = []
    if data["factory_no"] and not style.factory_no:
        style.factory_no = data["factory_no"]
        updated.append("factory_no")
    if data["material"] and not style.material:
        style.material = data["material"]
        updated.append("material")
    if data["factory"] and not style.factory:
        style.factory = data["factory"]
        updated.append("factory")
    return {
        "style_no": style.style_no,
        "updated": updated,
        "found": True,
        "matched_count": data["matched_count"],
    }
