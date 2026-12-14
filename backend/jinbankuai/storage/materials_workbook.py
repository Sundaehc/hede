"""Read one product materials workbook without running formulas or the catalog generator."""

from dataclasses import dataclass
from datetime import date, datetime
from hashlib import sha256
from pathlib import PureWindowsPath
import re
from unicodedata import normalize
from uuid import UUID

from jinbankuai.storage.catalog_generator import CatalogGeneratorError, MAX_COLUMNS, MAX_ROWS, _open_source
from jinbankuai.storage.materials_fields import EDITABLE_FIELDS, MATERIAL_FIELDS, MAX_FIELD_TEXT, material_summary
from jinbankuai.storage.meeting_workflow import WorkflowConflict

MAX_VARIANTS = 250
CODE = re.compile(r"[A-Z0-9][A-Z0-9_.-]{0,31}")
HEADERS = {
    "sku": ("货号", "完整货号", "SKU"),
    "style_code": ("款号", "原始款号"),
    "color_code": ("颜色代码", "颜色码", "色码"),
    "factory_no": ("工厂货号", "厂货号"),
    "color_name": ("颜色名称", "颜色"),
    "permanent_style_id": ("永久UUID", "进板块永久UUID", "永久身份号", "permanent_style_id", "UUID"),
    "product_name": ("品名", "商品名称"),
    "factory": ("供货单位", "供应商名", "供应商名称", "工厂", "工厂名称"),
    "cost": ("单价(含包)单位:元", "单价(含包不含税)单位:元", "单价(含包不含税)", "单价(含包)", "含包单价", "含包装成本", "成本价"),
    "factory_price": ("工厂裸价", "裸价", "裸价(元)", "工厂出货价"),
    "heel_height": ("跟高", "跟高(CM)"),
    "shoe_width": ("鞋宽", "鞋宽(CM)"),
    "shoe_length": ("鞋长", "鞋长(CM)"),
    "shaft_circumference": ("筒围", "女靴筒围(CM)"),
    "shaft_height": ("筒高", "女靴帮高/筒高(CM)"),
    "inner_height": ("内增高", "有无内增高"),
    "shoe_upper": ("鞋帮", "鞋帮高度", "鞋帮高度(单鞋)"),
    "size_range": ("尺码段", "码段"),
    "launch_date": ("上市时间", "上市日期"),
    "first_order_date": ("首单时间", "首单日期"),
}


def _header(value):
    return re.sub(r"[\s,，]+", "", normalize("NFKC", str(value or ""))).casefold()


HEADER_KEYS = ({_header(label): key for key, label in EDITABLE_FIELDS.items()} |
               {_header(title): key for key, titles in HEADERS.items() for title in titles})


@dataclass(frozen=True)
class ParsedWorkbook:
    filename: str
    sha256: str
    sheet_name: str
    style_code: str | None
    factory_no: str | None
    stated_uuid: str | None
    variants: list[dict]
    warnings: list[str]

    @property
    def codes(self):
        return {code for code in (self.style_code, *(row["sku"] for row in self.variants)) if code is not None}

    def upload(self):
        return {"filename": self.filename, "sha256": self.sha256, "sheet_name": self.sheet_name,
                "style_code": self.style_code, "factory_no": self.factory_no, "variant_count": len(self.variants),
                "stated_uuid": self.stated_uuid}


def _value(cells, columns, key):
    i = columns.get(key)
    return cells[i] if i is not None and i < len(cells) else None


def _text(cell, name, row, limit=128, *, preserve_code=False, allow_date=False):
    if cell is None or cell.value is None:
        return None
    value = cell.value
    if cell.data_type in ("f", "e"):
        raise WorkflowConflict(f"第 {row} 行的{name}不是固定值，请在 Excel 中粘贴为值再上传")
    if allow_date and isinstance(value, date):
        return (value.date() if isinstance(value, datetime) else value).isoformat()
    if preserve_code and not isinstance(value, str):
        if type(value) not in (int, float) or not 0 <= value < 10**15 or int(value) != value:
            raise WorkflowConflict(f"第 {row} 行的{name}须保留为文本或整数代码")
        fmt = cell.number_format
        if re.fullmatch(r"0{1,32}", fmt or ""):
            value = str(int(value)).zfill(len(fmt))
        elif fmt in ("General", "@"):
            value = str(int(value))
        else:
            raise WorkflowConflict(f"第 {row} 行的{name}格式不明确，请保存为文本")
    if not isinstance(value, (str, int, float)) or isinstance(value, bool):
        raise WorkflowConflict(f"第 {row} 行的{name}格式无效")
    result = str(value).strip()
    if len(result) > limit or any(ord(char) < 32 and char not in "\r\n\t" for char in result):
        raise WorkflowConflict(f"第 {row} 行的{name}过长或含无效字符")
    return result or None


def _sku(cell, name, row):
    value = _text(cell, name, row, limit=32, preserve_code=True)
    if value is None:
        return None
    code = value.upper()
    if not CODE.fullmatch(code) or code.startswith("PENDING-"):
        raise WorkflowConflict(f"第 {row} 行的{name}不是有效商品编号")
    return code


def _identifier(cell, row):
    value = _text(cell, "永久 UUID", row, limit=36)
    if not value:
        return None
    try:
        uid = str(UUID(value))
    except ValueError as exc:
        raise WorkflowConflict(f"第 {row} 行的永久 UUID 无效") from exc
    if value.lower() != uid:
        raise WorkflowConflict(f"第 {row} 行的永久 UUID 格式无效")
    return uid


def _present(cell):
    return cell is not None and cell.value is not None and bool(str(cell.value).strip())


def _columns(cells):
    groups = {}
    for i, cell in enumerate(cells):
        key = HEADER_KEYS.get(_header(cell.value))
        if key:
            groups.setdefault(key, []).append(i)
    if not {"sku", "factory_no"} <= groups.keys() or not (MATERIAL_FIELDS.keys() & groups.keys()
                                                             or "cost" in groups or "factory_price" in groups):
        return None
    if any(len(positions) > 1 for positions in groups.values()):
        raise WorkflowConflict("Excel 表头里存在重复业务列，请保留一列后再上传")
    return {key: positions[0] for key, positions in groups.items()}


def _read_sheet(sheet):
    if (sheet.max_row or 0) > MAX_ROWS or (sheet.max_column or 0) > MAX_COLUMNS:
        raise WorkflowConflict("资料表的行列超出限制")
    sheet.reset_dimensions()
    columns = None
    variants = []
    skus, stated_uuids, styles = set(), set(), set()
    for row, cells in enumerate(sheet.iter_rows(), 1):
        if row > MAX_ROWS or len(cells) > MAX_COLUMNS:
            raise WorkflowConflict("资料表的行列超出限制")
        if row <= 25:
            possible = _columns(cells)
            if possible is not None:
                if columns is not None:
                    raise WorkflowConflict("一个工作表只允许一处资料表头，请按款单独上传")
                columns = possible
                continue
        if columns is None:
            if row >= 25:
                return None
            continue
        sku_cell = _value(cells, columns, "sku")
        factory_cell = _value(cells, columns, "factory_no")
        style_cell = _value(cells, columns, "style_code")
        has_product_details = any(_present(_value(cells, columns, key))
                                  for key in (*MATERIAL_FIELDS, "color_name", "product_name"))
        if not (_present(sku_cell) or _present(style_cell) or (_present(factory_cell) and has_product_details)):
            continue  # 表底的价格公式、供应商说明等没有商品行身份。
        sku = _sku(sku_cell, "货号", row)
        explicit_style = _sku(style_cell, "款号", row)
        color = _sku(_value(cells, columns, "color_code"), "颜色代码", row)
        if not sku:
            style_code = explicit_style
            if explicit_style or color:
                raise WorkflowConflict(f"第 {row} 行有款号或色码但没有完整货号，请补齐后上传")
        elif explicit_style:
            if (not sku.startswith(explicit_style) or (color and sku != explicit_style + color)
                    or (not color and len(sku) - len(explicit_style) not in (0, 2))):
                raise WorkflowConflict(f"第 {row} 行的款号、货号和颜色代码不一致")
            style_code = explicit_style
        elif color:
            if not sku.endswith(color) or len(sku) <= len(color):
                raise WorkflowConflict(f"第 {row} 行的货号和颜色代码不一致")
            style_code = sku[:-len(color)]
        elif len(sku) > 2 and sku[-2:].isalnum():
            style_code = sku[:-2]  # 赫德返还表的原始货号 + 两位色码；这个值只用于核对，不建档。
        else:
            raise WorkflowConflict(f"第 {row} 行的货号未包含可识别的款号与色码")
        if sku and sku in skus:
            raise WorkflowConflict(f"第 {row} 行的货号重复，请每个颜色只保留一行")
        if sku:
            skus.add(sku)
        if style_code:
            styles.add(style_code)
        identity = _identifier(_value(cells, columns, "permanent_style_id"), row)
        if identity:
            stated_uuids.add(identity)
        factory_no = _text(factory_cell, "工厂货号", row, limit=256, preserve_code=True)
        record = {"row_number": row, "sku": sku, "factory_no": factory_no,
                  "factory": _text(_value(cells, columns, "factory"), "供货单位", row),
                  "color_code": color or (sku[len(style_code):] or None if sku and style_code else None)}
        for field, label in EDITABLE_FIELDS.items():
            if field != "color_code":
                record[field] = _text(_value(cells, columns, field), label, row, MAX_FIELD_TEXT,
                                      preserve_code=field == "international_code",
                                      allow_date=field in ("launch_date", "first_order_date"))
        record["material"] = material_summary(record)
        variants.append(record)
        if len(variants) > MAX_VARIANTS:
            raise WorkflowConflict(f"一次最多上传 {MAX_VARIANTS} 个颜色明细")
    if not variants:
        return None
    if len(styles) > 1 or len(stated_uuids) > 1 or (skus and len(skus) != len(variants)):
        raise WorkflowConflict("该工作表包含不同款号、不同永久 UUID 或未编号的混合明细，请每款分开上传")
    factory_nos = {row["factory_no"] for row in variants if row["factory_no"]}
    if len(factory_nos) > 1:
        raise WorkflowConflict("工作表包含不同工厂货号，请核对后按款上传")
    if not skus and (not factory_nos or any(not row["factory_no"] for row in variants)):
        raise WorkflowConflict("没有正式货号时，每个颜色明细须填写同一个工厂货号")
    return variants, next(iter(styles), None), next(iter(factory_nos), None), next(iter(stated_uuids), None)


def parse_workbook(raw: bytes, filename: str | None) -> ParsedWorkbook:
    name = PureWindowsPath(filename or "").name
    if not name or len(name) > 255 or any(ord(char) < 32 for char in name) or not name.lower().endswith(".xlsx"):
        raise WorkflowConflict("请上传有效的 .xlsx 资料表")
    book = None
    try:
        book = _open_source(raw, data_only=False, plain_xlsx=True)
        if len(book.worksheets) > 20:
            raise WorkflowConflict("工作表数量过多，请只保留本款的资料表")
        matched = []
        for sheet in book.worksheets:
            if parsed := _read_sheet(sheet):
                matched.append((sheet.title, parsed))
        if len(matched) != 1:
            raise WorkflowConflict("请选择仅含一张有效资料表的工作簿；不同款须使用不同文件")
        sheet_name, (variants, style_code, factory_no, stated_uuid) = matched[0]
    except CatalogGeneratorError as exc:
        raise WorkflowConflict(str(exc)) from exc
    except WorkflowConflict:
        raise
    except Exception as exc:
        raise WorkflowConflict("Excel 解析失败，请检查工作簿格式") from exc
    finally:
        if book is not None:
            book.close()
    warnings = []
    if not style_code:
        warnings.append("表内没有正式货号，请在网页填写并核对本款归属后再提交。")
    return ParsedWorkbook(name, sha256(raw).hexdigest(), sheet_name, style_code, factory_no, stated_uuid, variants, warnings)
