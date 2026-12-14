"""Run the configured 商品档案导入生成器 without launching its desktop UI."""

import math
import re
import zipfile
from bisect import bisect_right
from collections import defaultdict
from dataclasses import dataclass, replace
from datetime import date, time
from io import BytesIO
from pathlib import Path, PureWindowsPath
from types import ModuleType
from xml.etree.ElementTree import ParseError, iterparse

from openpyxl import load_workbook
from openpyxl.cell.read_only import EMPTY_CELL
from openpyxl.utils.cell import range_boundaries

from jinbankuai.storage.materials_import import MAX_BYTES

MAX_ROWS = 10010
MAX_COLUMNS = 256
_QDB_HEADERS = {
    "full_code": ("货号",),
    "factory_item_code": ("工厂货号",),
    "source_color_name": ("颜色名称", "颜色"),
    "product_name": ("品名",),
    "upper_material": ("鞋面材质",),
    "lining_material": ("内里材质",),
    "insole_material": ("鞋垫材质",),
    "sole_material": ("大底材质",),
    "shaft_material": ("筒帮材质",),
    "single_or_fleece": ("单里/棉里",),
    "heel_height": ("跟高", "跟高(CM)"),
    "boot_height": ("女靴帮高/筒高(CM)", "筒高"),
    "boot_circumference": ("女靴筒围(CM)", "筒围"),
    "inner_height": ("有无内增高", "内增高"),
    "size_range": ("码段",),
    "shoe_box_spec": ("鞋盒规格",),
    "cost": ("单价(含包不含税)单位:元", "单价(含包)单位:元", "单价(含包不含税)",
             "单价(含包)", "单价", "单价(元)"),
    "shoe_tip_style": ("鞋头款式",),
    "heel_sole_style": ("跟底款式",),
    "fashion_element": ("流行元素", "*流行元素"),
    "back_heel_height": ("后跟高",),
    "shoe_upper": ("鞋帮高度", "鞋帮高度(单鞋)"),
    "opening_depth": ("开口深度", "开口深度(单鞋)"),
    "boot_shaft": ("靴筒", "靴筒(靴子)"),
    "closure_method": ("闭合方式",),
    "shoe_mesh_type": ("鞋网面类型",),
}


class CatalogGeneratorError(ValueError):
    """The source attachment cannot be converted."""


class CatalogGeneratorConfigurationError(RuntimeError):
    """The configured generator installation cannot be used."""


@dataclass(frozen=True)
class CatalogConversion:
    workbook: bytes
    rows_by_style: dict[str, tuple[dict[str, object], ...]]
    mode: str


@dataclass(frozen=True)
class CatalogSource:
    generator: ModuleType
    mode: str
    records_by_style: dict[str, list[dict]]
    permanent_style_ids: dict[str, str]


@dataclass(frozen=True)
class _CodeCell:
    value: str
    number_format: str


@dataclass(frozen=True)
class _SourceSheet:
    rows: list[tuple]
    max_column: int
    header_row: int = 0
    code_columns: frozenset[int] = frozenset()

    @property
    def max_row(self) -> int:
        return len(self.rows)

    def cell(self, row: int, column: int | None):
        values = self.rows[row - 1]
        cell = values[column - 1] if column is not None and 1 <= column <= len(values) else EMPTY_CELL
        if cell.data_type == "e":
            return EMPTY_CELL
        value = cell.value
        if row <= self.header_row or column not in self.code_columns or value is None or isinstance(value, str):
            return cell
        if (type(value) not in (int, float) or not math.isfinite(value)
                or not 0 <= value < 10**15 or int(value) != value):
            raise CatalogGeneratorError(f"资料表的货号或色码须保留为文本（第{row}行）")
        fmt = cell.number_format
        code = str(int(value))
        if re.fullmatch(r"0{1,32}", fmt or ""):
            return _CodeCell(code.zfill(len(fmt)), fmt)
        if fmt in ("General", "@"):
            return _CodeCell(code, fmt)
        raise CatalogGeneratorError(f"资料表的货号或色码使用了无法可靠识别的格式（第{row}行）")


class _CachedBook:
    def close(self):
        """The adapter owns the source workbook; desktop functions only read its cached rows."""


def _load_generator(generator_dir: str | Path) -> ModuleType:
    """Load only the installation named in server configuration."""
    if not str(generator_dir).strip():
        raise CatalogGeneratorConfigurationError("未配置商品档案导入生成器目录")
    root = Path(generator_dir)
    if (root / "QDB_Shoe_Generator").is_dir():
        root /= "QDB_Shoe_Generator"
    source = root / "qdb_shoe_generator.pyw"
    if not source.is_file():
        raise CatalogGeneratorConfigurationError("商品档案导入生成器缺少源码")
    module = ModuleType("_jinbankuai_catalog_generator")
    module.__file__ = str(source.resolve())
    try:
        exec(compile(source.read_bytes(), module.__file__, "exec"), module.__dict__)
    except (ImportError, OSError, SyntaxError) as exc:
        raise CatalogGeneratorConfigurationError("无法加载商品档案导入生成器及其依赖") from exc
    required = (
        "detect_source_mode", "build_records", "build_ns_records", "read_color_map",
        "make_output_workbook", "make_output_workbook_from_ns", "find_header_row", "normalize_header",
        "clean", "parse_cost_value",
    )
    if (not all(callable(getattr(module, name, None)) for name in required)
            or not isinstance(getattr(module, "NS_INPUT_HEADERS", None), dict)
            or not isinstance(getattr(module, "NS_OPTIONAL_INPUT_HEADERS", None), dict)):
        raise CatalogGeneratorConfigurationError("商品档案导入生成器版本缺少转换函数")
    return module


def _open_source(content: bytes, *, data_only: bool = True, plain_xlsx: bool = False):
    """Bound decompression and reject DTDs before openpyxl parses XML."""
    if not content or len(content) > MAX_BYTES:
        raise CatalogGeneratorError("资料文件为空或超过5MB")
    try:
        with zipfile.ZipFile(BytesIO(content)) as archive:
            entries = archive.infolist()
            if len(entries) > 2000 or sum(entry.file_size for entry in entries) > 40 * 1024 * 1024:
                raise CatalogGeneratorError("工作簿解压内容过大")
            if plain_xlsx and any("vbaproject" in entry.filename.lower() or "macrosheets/" in entry.filename.lower() for entry in entries):
                raise CatalogGeneratorError("只接收不含宏的 .xlsx 资料表")
            for entry in entries:
                if entry.is_dir():
                    continue
                with archive.open(entry) as member:
                    tail = b""
                    while chunk := member.read(65536):
                        block = tail + chunk.replace(b"\x00", b"")
                        if b"<!DOCTYPE" in block:
                            raise CatalogGeneratorError("资料表包含不支持的 XML 文档类型声明")
                        tail = block[-8:]
        return load_workbook(BytesIO(content), read_only=True, data_only=data_only, keep_links=False)
    except CatalogGeneratorError:
        raise
    except Exception as exc:
        raise CatalogGeneratorError("Excel解析失败，请检查文件格式") from exc


def _cache_first_sheet(source) -> _SourceSheet:
    """Cache one streaming pass and enforce limits on the actual dimensions."""
    if not source.worksheets:
        raise CatalogGeneratorError("资料文件没有工作表")
    first = source.worksheets[0]
    if (first.max_row or 0) > MAX_ROWS or (first.max_column or 0) > MAX_COLUMNS:
        raise CatalogGeneratorError("资料表最多支持10000条资料、256列")
    first.reset_dimensions()
    rows = []
    max_column = 0
    try:
        for cells in first.iter_rows():
            if len(rows) >= MAX_ROWS or len(cells) > MAX_COLUMNS:
                raise CatalogGeneratorError("资料表最多支持10000条资料、256列")
            rows.append(cells)
            max_column = max(max_column, len(cells))
    except CatalogGeneratorError:
        raise
    except Exception as exc:
        raise CatalogGeneratorError("资料第一页解析失败，请检查文件格式") from exc
    return _SourceSheet(rows, max_column)


def _named_qdb_columns(generator: ModuleType, sheet: _SourceSheet):
    """The desktop generator falls back to physical columns; unattended import must not."""
    row, _ = generator.find_header_row(sheet, ["货号", "工厂货号"])
    headers = defaultdict(list)
    if row is not None:
        for column in range(1, sheet.max_column + 1):
            name = generator.normalize_header(sheet.cell(row, column).value)
            if name:
                headers[name].append(column)
    columns = {}
    for field, aliases in _QDB_HEADERS.items():
        columns[field] = None
        for label in aliases:
            matches = headers.get(generator.normalize_header(label), ())
            if len(matches) > 1:
                raise CatalogGeneratorError(f"资料表含重复列名：{label}")
            if matches:
                columns[field] = matches[0]
                break
    return row, columns


def _vertical_merges(source, columns: set[int]) -> dict[int, list[tuple[int, int]]]:
    """Read merge ranges the read-only workbook does not expose."""
    merges = defaultdict(list)
    try:
        with source.worksheets[0]._get_source() as xml:
            for _, element in iterparse(xml):
                if element.tag.endswith("}mergeCell"):
                    left, start, right, end = range_boundaries(element.attrib["ref"])
                    if left == right and left in columns and start < end and start <= MAX_ROWS:
                        merges[left].append((start, min(end, MAX_ROWS)))
                element.clear()
    except (ParseError, OSError, KeyError, TypeError, ValueError) as exc:
        raise CatalogGeneratorError("资料表的合并单元格信息无法读取") from exc
    for spans in merges.values():
        spans.sort()
        if any(end >= next_start for (_, end), (next_start, _) in zip(spans, spans[1:])):
            raise CatalogGeneratorError("资料表含重叠的合并单元格")
    return merges


def _merged_anchor(merges, col, row_no, header_row):
    spans = merges.get(col, ())
    index = bisect_right(spans, (row_no, MAX_ROWS + 1)) - 1
    if index >= 0:
        start, end = spans[index]
        if header_row < start < row_no <= end:
            return start
    return None


def _restore_qdb_blanks(generator, sheet, rows, row_styles, merges, header_row, columns):
    """Use real source values, with only explicit same-style vertical merges filling blanks."""
    fields = [(field, col) for field, col in columns.items()
              if field != "full_code" and col is not None]
    for row_no, record in rows:
        for field, col in fields:
            cell = sheet.cell(row_no, col)
            if generator.clean(cell.value) is None:
                start = _merged_anchor(merges, col, row_no, header_row)
                if start and row_styles.get(start) == row_styles[row_no]:
                    cell = sheet.cell(start, col)
            record[field] = generator.parse_cost_value(cell.value) if field == "cost" else generator.clean(cell.value)
            if field == "cost":
                record["cost_number_format"] = cell.number_format if record[field] is not None else None


def _write_output(generator: ModuleType, records: list[dict], mode: str):
    if any(not (Path(generator.__file__).parent / name).is_file()
           for name in ("color_map.json", "qdb_fixed_template.xlsx")):
        raise CatalogGeneratorConfigurationError("商品档案导入生成器缺少颜色字典或固定模板")
    try:
        colors, reverse = generator.read_color_map()
        if mode == "ns":
            return generator.make_output_workbook_from_ns(records, colors, reverse)
        return generator.make_output_workbook(records, colors)
    except (OSError, KeyError, ValueError, zipfile.BadZipFile) as exc:
        raise CatalogGeneratorConfigurationError("无法使用商品档案导入生成器的颜色字典或模板") from exc


def _json_value(value):
    if isinstance(value, (date, time)):
        return value.isoformat()
    if isinstance(value, float) and not math.isfinite(value):
        raise CatalogGeneratorError("资料含无效数字")
    if isinstance(value, (bool, str, int, float)):
        return value
    return str(value)


def _identity_columns(generator, sheet, header_row, labels):
    names = {generator.normalize_header(label) for label in labels}
    columns = [col for col in range(1, sheet.max_column + 1)
               if generator.normalize_header(sheet.cell(header_row, col).value) in names]
    if len(columns) > 1:
        raise CatalogGeneratorError(f"资料表只能有一列{labels[0]}")
    return columns[0] if columns else None


def _source_rows(generator, sheet, records, header_row, code_column, order_color_col=None):
    rows = []
    row_no = header_row
    for record in records:
        full = record["full_code"]
        for row_no in range(row_no + 1, sheet.max_row + 1):
            code = generator.clean(sheet.cell(row_no, code_column).value)
            if str(code or "") == full:
                if order_color_col and not generator.clean(sheet.cell(row_no, order_color_col).value):
                    continue
                break
        else:
            raise CatalogGeneratorError("无法将生成记录与原表货号一一对应")
        rows.append((row_no, record))
    return rows


def _group_records(generator, sheet, rows, mode, header_row, base_col, explicit_color_col, merges):
    id_col = _identity_columns(generator, sheet, header_row,
                               ("永久UUID", "进板块永久UUID", "永久身份号", "permanent_style_id"))
    groups, ids, full_codes = defaultdict(list), {}, set()
    row_styles = {}
    for row_no, record in rows:
        full = record["full_code"]
        if mode == "ns":
            base = record["spu"]
        else:
            source_style = generator.clean(sheet.cell(row_no, base_col).value)
            if base_col and source_style is None:
                anchor = _merged_anchor(merges, base_col, row_no, header_row)
                if anchor in row_styles:
                    source_style = generator.clean(sheet.cell(anchor, base_col).value)
            source_color = generator.clean(sheet.cell(row_no, explicit_color_col).value)
            base = source_style
            if source_color is not None and source_color != record["color_code"]:
                raise CatalogGeneratorError(f"资料表的货号、款号与颜色代码不一致（第{row_no}行）")
            if base is not None:
                if full != base + record["color_code"] and (source_color is not None or full != base):
                    raise CatalogGeneratorError(f"资料表的货号、款号与颜色代码不一致（第{row_no}行）")
            elif source_color is not None:
                base = full[:-len(source_color)]
        permanent_id = generator.clean(sheet.cell(row_no, id_col).value) if id_col else None
        base = str(base or full).strip()
        if full in full_codes:
            raise CatalogGeneratorError(f"资料表有重复的完整货号（第{row_no}行）")
        full_codes.add(full)
        if permanent_id:
            key = str(permanent_id).strip().lower()
            if len(key) > 64 or (base in ids and ids[base] != key):
                raise CatalogGeneratorError(f"同款的永久身份无效或不一致（第{row_no}行）")
            ids[base] = key
        groups[base].append({**record, "row_number": row_no})
        row_styles[row_no] = base
    if len(set(ids.values())) != len(ids):
        raise CatalogGeneratorError("同一永久身份对应多个款号，请用款号列归并同款的颜色行")
    return dict(groups), ids, row_styles


def read_catalog_workbook(
    content: bytes, filename: str, *, generator_dir: str | Path,
) -> CatalogSource:
    """Parse attachment data while using its filename only to detect the supplier."""
    filename = PureWindowsPath(filename or "").name
    if "\x00" in filename or Path(filename).suffix.lower() not in {".xlsx", ".xlsm"}:
        raise CatalogGeneratorError("商品档案资料只接受 XLSX 或 XLSM")
    generator = _load_generator(generator_dir)
    source = _open_source(content)
    try:
        sheet = _cache_first_sheet(source)
        generator.read_source_sheet = lambda _filename: (_CachedBook(), sheet)
        mode = generator.detect_source_mode(filename)
        if mode not in {"qdb", "hejin", "ns"}:
            raise CatalogGeneratorConfigurationError("商品档案导入生成器返回了未知资料类型")
        base_col = order_color_col = explicit_color_col = None
        merges = {}
        if mode == "ns":
            required = generator.NS_INPUT_HEADERS
            header_row, _ = generator.find_header_row(sheet, required.values())
            ns_columns = {name: _identity_columns(generator, sheet, header_row, (label,)) if header_row else None
                          for name, label in {**required, **generator.NS_OPTIONAL_INPUT_HEADERS}.items()}
            missing = [label for name, label in required.items() if ns_columns[name] is None]
            if missing:
                raise CatalogGeneratorError("NS表未找到表头：" + "、".join(missing))
            code_column = ns_columns["item_code"]
            order_color_col = ns_columns["order_color_name"]
            sheet = replace(sheet, header_row=header_row, code_columns=frozenset(
                [code_column, ns_columns["spu"], ns_columns["factory_item_code"]],
            ))
            generator.ns_source_columns = lambda _sheet: (header_row, ns_columns)
            records = generator.build_ns_records(filename)
        else:
            header_row, columns = _named_qdb_columns(generator, sheet)
            code_column = columns["full_code"]
            if header_row and code_column:
                base_col = _identity_columns(generator, sheet, header_row, ("款号",))
                explicit_color_col = _identity_columns(generator, sheet, header_row, ("颜色代码",))
                sheet = replace(sheet, header_row=header_row, code_columns=frozenset(
                    col for col in (code_column, base_col, explicit_color_col, columns["factory_item_code"])
                    if col is not None
                ))
            generator.source_columns_from_header = lambda _sheet: (header_row, columns)
            records = generator.build_records(filename)
            if header_row and code_column and records:
                merges = _vertical_merges(source, {col for col in (*columns.values(), base_col) if col is not None})
        if not records or not header_row or not code_column:
            raise CatalogGeneratorError("资料表没有可生成档案的有效货号")
        rows = _source_rows(generator, sheet, records, header_row, code_column, order_color_col)
        groups, ids, row_styles = _group_records(
            generator, sheet, rows, mode, header_row, base_col, explicit_color_col, merges,
        )
        if mode != "ns":
            _restore_qdb_blanks(generator, sheet, rows, row_styles, merges, header_row, columns)
    except CatalogGeneratorError:
        raise
    except ValueError as exc:
        raise CatalogGeneratorError(str(exc)) from exc
    finally:
        source.close()
    return CatalogSource(generator, mode, groups, ids)


def render_catalog_workbook(source: CatalogSource, style_no: str) -> CatalogConversion:
    """Use the desktop template for exactly one style and emit literal cell values."""
    records = source.records_by_style[style_no]
    output = _write_output(source.generator, records, source.mode)
    try:
        sheet = output.worksheets[0]
        headers = {cell.column: cell.value for cell in sheet[1] if isinstance(cell.value, str) and cell.value}
        if list(headers.values()).count("货号") != 1:
            raise CatalogGeneratorConfigurationError("商品档案生成模板须有且仅有一列货号")
        rows = []
        for row_number, record in enumerate(records, start=2):
            row = {}
            for column, header in headers.items():
                cell = sheet.cell(row_number, column)
                if cell.value is None:
                    continue
                if cell.data_type == "e":
                    cell.value = None
                    continue
                if isinstance(cell.value, str):
                    if not cell.value.strip():
                        continue
                    if cell.data_type == "f":
                        cell.data_type = "s"
                row[header] = _json_value(cell.value)
            if row.get("货号") != record["full_code"]:
                raise CatalogGeneratorConfigurationError("生成档案的货号与原资料不一致")
            rows.append(row)
        data = BytesIO()
        output.save(data)
        return CatalogConversion(
            workbook=data.getvalue(),
            rows_by_style={style_no: tuple(rows)},
            mode=source.mode,
        )
    finally:
        output.close()
