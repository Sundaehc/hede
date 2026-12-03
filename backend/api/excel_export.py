from __future__ import annotations

import unicodedata
from collections.abc import Callable, Iterable, Mapping, Sequence

from openpyxl.cell import WriteOnlyCell
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

EXCEL_MAX_DATA_ROWS = 1_048_575

DEFAULT_TEXT_HEADER_KEYWORDS = (
    "ID",
    "id",
    "编号",
    "编码",
    "货号",
    "条码",
    "款号",
    "代码",
    "国际码",
    "单据编号",
)
DEFAULT_NUMERIC_HEADER_KEYWORDS = (
    "数量",
    "金额",
    "成本",
    "单价",
    "价格",
    "完成率",
    "库存",
    "销量",
    "销售额",
    "退货",
)
DEFAULT_DATE_HEADER_KEYWORDS = ("日期", "时间")

DEFAULT_WIDTH_BY_HEADER = {
    "行号": 8,
    "序号": 8,
    "ID": 14,
    "id": 14,
    "商品ID": 18,
    "商品编码": 20,
    "货品编码": 20,
    "商品编号": 20,
    "货号": 20,
    "原始货号": 20,
    "国际码": 22,
    "款式编码": 20,
    "款号": 20,
    "工厂货号": 18,
    "颜色条码": 12,
    "尺码条码": 12,
    "条码": 28,
    "单据编号": 24,
    "商品名": 28,
    "商品名称": 28,
    "商品全名": 30,
    "颜色及规格": 18,
    "颜色名称": 14,
    "仓库全名": 18,
    "供应商": 20,
    "单位全名": 18,
    "供应商名": 20,
    "供应商商品款号": 20,
    "摘要": 24,
    "采购单备注": 24,
    "附加说明": 18,
    "商品备注": 18,
    "鞋面材质": 16,
    "内里材质": 16,
    "大底材质": 16,
    "鞋垫材质": 16,
    "执行标准": 18,
    "产品型号": 18,
    "录单日期": 13,
    "到货日期": 13,
    "订货日期": 13,
    "交货日期": 13,
    "采购日期": 13,
    "协议到货日期": 14,
    "上市时间": 13,
    "首单时间": 13,
}


def _cell_text(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def _display_width(value: object) -> int:
    text = _cell_text(value)
    width = 0
    for char in text:
        width += 2 if unicodedata.east_asian_width(char) in {"F", "W", "A"} else 1
    return width


def _header_matches(header: str, keywords: tuple[str, ...]) -> bool:
    return any(keyword in header for keyword in keywords)


def style_excel_worksheet(
    worksheet,
    *,
    width_by_header: Mapping[str, int] | None = None,
    text_headers: set[str] | None = None,
    numeric_headers: set[str] | None = None,
    min_width: int = 10,
    max_width: int = 42,
    freeze_panes: str | None = "A2",
    auto_filter: bool = True,
    check_cancelled: Callable[[], None] | None = None,
) -> None:
    if worksheet.max_row < 1 or worksheet.max_column < 1:
        return

    widths = {**DEFAULT_WIDTH_BY_HEADER, **(dict(width_by_header or {}))}
    explicit_text_headers = text_headers or set()
    explicit_numeric_headers = numeric_headers or set()
    header_font = Font(name="宋体", size=10, bold=True)
    body_font = Font(name="宋体", size=10)
    fill = PatternFill("solid", fgColor="F2F2F2")
    header_alignment = Alignment(horizontal="center", vertical="center", wrap_text=False)
    text_alignment = Alignment(horizontal="left", vertical="center", wrap_text=False)
    center_alignment = Alignment(horizontal="center", vertical="center", wrap_text=False)
    number_alignment = Alignment(horizontal="right", vertical="center", wrap_text=False)

    worksheet.row_dimensions[1].height = 24
    for cell in worksheet[1]:
        cell.font = header_font
        cell.fill = fill
        cell.alignment = header_alignment

    for row_index in range(2, worksheet.max_row + 1):
        worksheet.row_dimensions[row_index].height = 20

    for col_index in range(1, worksheet.max_column + 1):
        if check_cancelled:
            check_cancelled()
        header = _cell_text(worksheet.cell(row=1, column=col_index).value)
        content_width = max(
            (_display_width(worksheet.cell(row=row_index, column=col_index).value) for row_index in range(1, worksheet.max_row + 1)),
            default=0,
        ) + 2
        if header in widths:
            width = max(widths[header], min(content_width, max_width))
        elif header.isdigit() and len(header) <= 3:
            width = 7
        else:
            width = max(min_width, min(content_width, max_width))
        worksheet.column_dimensions[get_column_letter(col_index)].width = width

        is_text_column = header in explicit_text_headers or _header_matches(header, DEFAULT_TEXT_HEADER_KEYWORDS)
        is_numeric_column = header in explicit_numeric_headers or _header_matches(header, DEFAULT_NUMERIC_HEADER_KEYWORDS)
        is_date_column = _header_matches(header, DEFAULT_DATE_HEADER_KEYWORDS)
        for row_index in range(2, worksheet.max_row + 1):
            if check_cancelled and row_index % 256 == 0:
                check_cancelled()
            cell = worksheet.cell(row=row_index, column=col_index)
            cell.font = body_font
            if is_text_column:
                cell.alignment = text_alignment
                cell.number_format = "@"
            elif is_numeric_column:
                cell.alignment = number_alignment
            elif is_date_column:
                cell.alignment = center_alignment
            else:
                cell.alignment = text_alignment

    if freeze_panes:
        worksheet.freeze_panes = freeze_panes
    if auto_filter:
        worksheet.auto_filter.ref = worksheet.dimensions


def style_excel_workbook(workbook, **kwargs) -> None:
    for worksheet in workbook.worksheets:
        style_excel_worksheet(worksheet, **kwargs)


def append_export_sheets(workbook, title: str, headers: list[str], rows: Iterable[Sequence[object]]) -> None:
    """Write large tables without storing or traversing an in-memory cell grid."""
    header_font = Font(name="宋体", size=10, bold=True)
    header_fill = PatternFill("solid", fgColor="F2F2F2")
    header_alignment = Alignment(horizontal="center", vertical="center")
    body_font = Font(name="宋体", size=10)
    alignments = {key: Alignment(horizontal=key, vertical="center") for key in ("left", "center", "right")}
    text_columns = [_header_matches(header, DEFAULT_TEXT_HEADER_KEYWORDS) for header in headers]
    last_column = get_column_letter(len(headers))

    def new_sheet(number: int):
        sheet = workbook.create_sheet(title if number == 1 else f"{title}{number}")
        sheet.freeze_panes = "A2"
        sheet.sheet_format.defaultRowHeight = 20
        sheet.row_dimensions[1].height = 24
        cells = []
        for index, header in enumerate(headers, 1):
            column = sheet.column_dimensions[get_column_letter(index)]
            column.width = DEFAULT_WIDTH_BY_HEADER.get(header, 7 if header.isdigit() else max(12, _display_width(header) + 4))
            column.font = body_font
            if text_columns[index - 1]:
                column.number_format = "@"
                column.alignment = alignments["left"]
            elif _header_matches(header, DEFAULT_NUMERIC_HEADER_KEYWORDS):
                column.alignment = alignments["right"]
            elif _header_matches(header, DEFAULT_DATE_HEADER_KEYWORDS):
                column.alignment = alignments["center"]
            else:
                column.alignment = alignments["left"]
            cell = WriteOnlyCell(sheet, value=header)
            cell.font, cell.fill, cell.alignment = header_font, header_fill, header_alignment
            cells.append(cell)
        sheet.append(cells)
        return sheet

    sheet_number = 1
    worksheet = new_sheet(sheet_number)
    row_count = 0
    for row in rows:
        if row_count == EXCEL_MAX_DATA_ROWS:
            worksheet.auto_filter.ref = f"A1:{last_column}{row_count + 1}"
            worksheet.close()
            sheet_number += 1
            worksheet = new_sheet(sheet_number)
            row_count = 0
        values = list(row)
        for index, value in enumerate(values):
            if isinstance(value, str) and value.startswith(("=", "#")):
                cell = WriteOnlyCell(worksheet, value=value)
                cell.data_type = "s"
                values[index] = cell
        worksheet.append(values)
        row_count += 1
    worksheet.auto_filter.ref = f"A1:{last_column}{row_count + 1}"
    worksheet.close()
