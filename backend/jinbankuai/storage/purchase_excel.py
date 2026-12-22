"""采购需求与运营审核共用的文件校验。只解析内存中的原件，不落盘或写库。"""

from datetime import date, datetime, time
from io import BytesIO
from pathlib import PureWindowsPath
import re
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

from fastapi import HTTPException
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import column_index_from_string, get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation
from PIL import Image

from jinbankuai.domain.purchase_sizes import MAX_QUANTITY, MAX_SIZES, normalize_size, validate_sizes

MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_ROWS = 200
SHEET = "采购需求"
HEADERS = ("货号", "数量", "期望到货日期", "渠道", "类别", "说明")
SIZE_HEADERS = tuple(f"尺码{size}" for size in range(34, 41))
MAX_COLUMNS = len(HEADERS) + MAX_SIZES
CHANNELS = ("全平台", "天猫", "唯品", "得物", "抖音", "京东", "拼多多")
CATEGORIES = ("老款", "新品", "活动", "季节", "其它")


def template_bytes() -> bytes:
    book = Workbook()
    sheet = book.active
    sheet.title = SHEET
    sheet.append(HEADERS + SIZE_HEADERS)
    sheet.freeze_panes = "C2"
    sheet.row_dimensions[1].height = 26
    for cell, width in zip(sheet[1], (22, 12, 19, 13, 13, 30, *([13] * len(SIZE_HEADERS)))):
        cell.font = Font(name="等线", size=11, bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="1C4E68" if cell.column <= len(HEADERS) else "16655C")
        cell.alignment = Alignment(horizontal="center", vertical="center")
        sheet.column_dimensions[cell.column_letter].width = width
    sheet.column_dimensions["A"].number_format = "@"
    sheet.column_dimensions["C"].number_format = "yyyy-mm-dd"
    for col, rule, prompt in (
        ("A", DataValidation(type="textLength", operator="between", formula1="3", formula2="64"),
         "请按文本填写完整货号，保留前导零和色码。"),
        ("B", DataValidation(type="whole", operator="between", formula1="1", formula2=str(MAX_QUANTITY)),
         "请填正整数，单位为双。右侧各尺码双数之和应等于本行数量。"),
        ("C", DataValidation(), "请按 YYYY-MM-DD 填写期望到货日期。"),
        ("D", DataValidation(type="list", formula1='"' + ','.join(CHANNELS) + '"'), "请选择渠道。"),
        ("E", DataValidation(type="list", formula1='"' + ','.join(CATEGORIES) + '"'), "请选择类别。"),
        ("F", DataValidation(type="textLength", operator="between", formula1="1", formula2="2000"),
         "请填写需求说明，最多 2000 字。"),
    ):
        rule.prompt = rule.error = prompt
        rule.showInputMessage = rule.showErrorMessage = True
        rule.add(f"{col}2:{col}{MAX_ROWS + 1}")
        sheet.add_data_validation(rule)
    last_col = get_column_letter(MAX_COLUMNS)
    size_title = DataValidation(showInputMessage=True, promptTitle="尺码列填写说明",
                                prompt=f"从 G 列起可连续填写 1 至 {MAX_SIZES} 列，例如尺码35.5、尺码XL。每个尺码只填一列。")
    size_title.add(f"G1:{last_col}1")
    sheet.add_data_validation(size_title)
    sizes = DataValidation(type="whole", operator="between", formula1="0", formula2=str(MAX_QUANTITY),
                           allow_blank=True, showInputMessage=True, showErrorMessage=True,
                           promptTitle="逐码填写申请双数", errorTitle="请检查配码",
                           prompt="每行按尺码填双数，合计须等于 B 列数量。未填的尺码留空，填 0 会保留。可修改或增加尺码列。",
                           error="请填非负整数，或留空。")
    sizes.add(f"G2:{last_col}{MAX_ROWS + 1}")
    sheet.add_data_validation(sizes)
    output = BytesIO()
    book.save(output)
    book.close()
    return output.getvalue()


def _check_file(name: str, data: bytes) -> str:
    if len(data) > MAX_FILE_BYTES:
        raise HTTPException(413, "每个文件不能超过 10 MiB")
    if not data:
        raise HTTPException(422, "请勿上传空文件")
    if not name or len(name) > 255 or name != name.strip() or re.search(r'[\x00-\x1f<>:"/\\|?*]', name):
        raise HTTPException(422, "请使用有效的文件名，不含路径或特殊字符")
    return PureWindowsPath(name).suffix.lower()


def _check_package(data: bytes) -> None:
    # 在交给工作簿解析器前限制解压、共享字符串和表格规模。文件名与扩展名均不作格式证明。
    if not data.startswith(b"PK\x03\x04"):
        raise HTTPException(415, "文件内容不是 XLSX 工作簿，请用模板另存为 .xlsx")
    with ZipFile(BytesIO(data)) as archive:
        parts = archive.infolist()
        names = {p.filename.lower() for p in parts}
        if len(parts) > 256 or sum(p.file_size for p in parts) > 24 * 1024 * 1024:
            raise HTTPException(413, "工作簿解压内容过大，请仅保留采购需求模板和明细")
        if len(names) != len(parts) or not {"xl/workbook.xml", "[content_types].xml"} <= names:
            raise HTTPException(415, "工作簿结构无效，请使用采购需求模板")
        for part in parts:
            path = part.filename.lower()
            if (part.flag_bits & 1 or part.compress_type not in (ZIP_STORED, ZIP_DEFLATED)
                    or path.startswith(("xl/externallinks/", "xl/embeddings/", "xl/activex/", "xl/macrosheets/"))
                    or path.endswith(".bin") or "vbaproject" in path):
                raise HTTPException(415, "请移除工作簿中的加密、宏、外部链接和嵌入对象")
            if not path.endswith((".xml", ".rels")):
                continue
            raw = archive.read(part)
            if b"\x00" in raw or b"<!DOCTYPE" in raw or b"<!ENTITY" in raw:
                raise HTTPException(415, "工作簿包含不支持的 XML 内容")
            if path == "[content_types].xml" and b"macroenabled" in raw.lower():
                raise HTTPException(415, "不支持启用宏的工作簿")
            if path.endswith(".rels"):
                for rel in ET.fromstring(raw):
                    if rel.get("TargetMode", "").lower() == "external" or re.match(r"^([a-z]+:|//)", rel.get("Target", ""), re.I):
                        raise HTTPException(415, "请移除工作簿中的外部链接")
            if path.startswith("xl/worksheets/") and path.endswith(".xml"):
                # 不信任 dimension 元数据，避免截断或漏审尾行。
                row = column = 0
                for event, el in ET.iterparse(BytesIO(raw), events=("start", "end")):
                    if event == "end":
                        el.clear()
                        continue
                    tag = el.tag.rsplit("}", 1)[-1]
                    if tag == "row":
                        current = int(el.get("r", "0"))
                        if not row < current <= MAX_ROWS + 1:
                            raise HTTPException(422, "请按原行序填写，第 2 至 201 行可填写 1 至 200 条采购需求")
                        row, column = current, 0
                    if tag == "f":
                        raise HTTPException(422, f"第 {row} 行含公式，请粘贴为值后重新上传")
                    if tag == "c":
                        address = re.fullmatch(r"([A-Z]{1,2})([1-9][0-9]{0,2})", el.get("r", ""))
                        if not row or not address or int(address[2]) != row:
                            raise HTTPException(422, f"第 {row} 行单元格位置异常，请重新下载模板")
                        index = column_index_from_string(address[1])
                        if not column < index <= MAX_COLUMNS:
                            raise HTTPException(422, f"第 {row} 行列顺序或范围有误，G 列起最多 {MAX_SIZES} 列尺码")
                        column = index


def _arrival(value, row: int) -> date:
    if isinstance(value, datetime) and value.time() == time.min:
        return value.date()
    if type(value) is date:
        return value
    if isinstance(value, str):
        try:
            parsed = date.fromisoformat(value)
            if value == parsed.isoformat():
                return parsed
        except ValueError:
            pass
    raise HTTPException(422, f"第 {row} 行期望到货日期须为有效的 YYYY-MM-DD 日期，不含时间")


def _line(values: list, row: int) -> dict:
    goods, qty, arrival, channel, category, description = values
    if not isinstance(goods, str) or not re.fullmatch(r"[A-Za-z0-9]{3,64}", goods):
        raise HTTPException(422, f"第 {row} 行货号请按文本填写 3 至 64 位英文字母或数字，保留前导零")
    if type(qty) not in (int, float) or not 1 <= qty <= MAX_QUANTITY or qty != int(qty):
        raise HTTPException(422, f"第 {row} 行数量须为 1 至 {MAX_QUANTITY} 的整数")
    if channel not in CHANNELS:
        raise HTTPException(422, f"第 {row} 行渠道须为{'、'.join(CHANNELS)}之一")
    if category not in CATEGORIES:
        raise HTTPException(422, f"第 {row} 行类别须为{'、'.join(CATEGORIES)}之一")
    if not isinstance(description, str) or not 1 <= len(description) <= 2000:
        raise HTTPException(422, f"第 {row} 行说明须为 1 至 2000 字的文本")
    return dict(goods_no=goods.upper(), quantity=int(qty), expected_arrival_date=_arrival(arrival, row),
                channel=channel, category=category, description=description)


def _size_headers(cells, *, attachment: bool) -> list[str]:
    titles = [cell.value for cell in cells]
    if tuple(titles[:len(HEADERS)]) != HEADERS:
        raise HTTPException(422, "第 1 行前六列须依次为" + "、".join(HEADERS))
    while titles[-1] in (None, ""):
        titles.pop()
    if len(titles) == len(HEADERS) and not attachment:
        raise HTTPException(422, "第 1 行缺少尺码列，请下载新版模板，从 G 列起按尺码填写双数")
    sizes = []
    for i, title in enumerate(titles[len(HEADERS):], len(HEADERS) + 1):
        where = f"第 1 行 {get_column_letter(i)} 列"
        if not isinstance(title, str) or not title.startswith("尺码"):
            raise HTTPException(422, f"{where}须连续填写尺码列名，例如尺码36")
        try:
            size = normalize_size(title[2:])
        except ValueError as exc:
            raise HTTPException(422, f"{where}的尺码无效，{exc}") from exc
        if size in sizes:
            raise HTTPException(422, f"{where}尺码 {size} 重复，请合并到同一列")
        sizes.append(size)
    return sizes


def _with_sizes(values: list, row: int, sizes: list[str]) -> dict:
    line = _line(values[:len(HEADERS)], row)
    quantities = values[len(HEADERS):]
    if any(v not in (None, "") for v in quantities[len(sizes):]):
        raise HTTPException(422, f"第 {row} 行含无表头的数据，请为每个尺码填写列名")
    if not sizes:  # 旧六列仅可随审核存档，不作为本次送审的配码。
        return line
    entries = []
    for size, qty in zip(sizes, quantities):
        if qty in (None, ""):
            continue
        if type(qty) not in (int, float) or not 0 <= qty <= MAX_QUANTITY or qty != int(qty):
            raise HTTPException(422, f"第 {row} 行尺码 {size} 的双数须为非负整数")
        entries.append({"size": size, "quantity": int(qty)})
    try:
        line["size_breakdown"] = validate_sizes(entries, line["quantity"])
    except ValueError as exc:
        raise HTTPException(422, f"第 {row} 行配码有误，{exc}") from exc
    return line


def parse_excel(name: str, data: bytes, *, attachment: bool = False) -> list[dict]:
    if _check_file(name, data) != ".xlsx":
        raise HTTPException(415, "请上传采购需求 .xlsx 模板，旧版 .xls 请先另存为 .xlsx")
    try:
        _check_package(data)
        book = load_workbook(BytesIO(data), read_only=True, data_only=False, keep_links=False)
        try:
            if book.sheetnames != [SHEET] or not book.worksheets or book[SHEET].sheet_state != "visible":
                raise HTTPException(422, "请仅保留一个可见工作表「采购需求」")
            sheet = book[SHEET]
            sheet.reset_dimensions()
            rows = sheet.iter_rows(max_col=MAX_COLUMNS)
            sizes = _size_headers(next(rows, ()), attachment=attachment)
            lines = []
            for i, cells in enumerate(rows, 2):
                if i > MAX_ROWS + 1:
                    raise HTTPException(422, "采购需求最多 200 行")
                values = [c.value.strip() if isinstance(c.value, str) else c.value for c in cells]
                if any(c.data_type in ("f", "e") or (isinstance(v, str) and v.startswith("="))
                       for c, v in zip(cells, values)):
                    raise HTTPException(422, f"第 {i} 行包含公式或错误值，请改为确定值")
                if any(v is not None and v != "" for v in values):
                    lines.append(_with_sizes(values, i, sizes))
            if not lines:
                raise HTTPException(422, "请在模板中填写至少 1 条采购需求")
            return lines
        finally:
            book.close()
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(422, "无法解析工作簿，请检查文件是否损坏或重新下载模板") from exc


def excel_fields(lines: list[dict]) -> list[dict]:
    dates = [line["expected_arrival_date"] for line in lines]
    return [
        {"label": "明细行数", "value": len(lines)},
        {"label": "货号数", "value": len({line["goods_no"] for line in lines})},
        {"label": "需求总量（双）", "value": sum(line["quantity"] for line in lines)},
        {"label": "最早期望到货日期", "value": str(min(dates)) if dates else None},
        {"label": "最晚期望到货日期", "value": str(max(dates)) if dates else None},
    ]


def validate_attachment(name: str, data: bytes) -> list[dict] | None:
    suffix = _check_file(name, data)
    if suffix == ".xlsx":
        return parse_excel(name, data, attachment=True)
    if suffix in (".png", ".jpg", ".jpeg"):
        fmt = "PNG" if suffix == ".png" else "JPEG"
        try:
            with Image.open(BytesIO(data), formats=[fmt]) as image:
                if image.width * image.height > 20_000_000:
                    raise HTTPException(413, "图片像素不能超过 2000 万")
                image.verify()
            with Image.open(BytesIO(data), formats=[fmt]) as image:
                image.load()
        except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as exc:
            raise HTTPException(415, "图片内容损坏或与扩展名不符") from exc
        return None
    if suffix == ".pdf":
        # 仅作附件保存，不打开文档。核对 PDF 头、尾及交叉引用表或交叉引用流的偏移。
        tail = re.search(rb"startxref\s+(\d{1,10})\s+%%EOF\s*\Z", data[-4096:])
        if re.match(rb"%PDF-(1\.[0-7]|2\.0)\s", data) and tail:
            offset = int(tail[1])
            if re.match(rb"(?:xref\s+\d+\s+\d+|\d+\s+\d+\s+obj\s*<<[^>]*?/Type\s*/XRef\b)", data[offset:offset+4096]):
                return None
        raise HTTPException(415, "PDF 文件格式无效或已损坏")
    raise HTTPException(415, "审核附件仅支持 XLSX、PNG、JPEG 和 PDF")
