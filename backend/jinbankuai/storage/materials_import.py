"""资料导入：显式选款/行/列映射，解析成功与流程完成同一事务。

正式模板原件尚未提供，最小字段映射不是公司模板定稿；不靠文件名/顺序猜款。
"""
import csv
from decimal import Decimal, InvalidOperation
from io import BytesIO, StringIO
from pathlib import Path
import zipfile

MAX_BYTES = 5 * 1024 * 1024
FIELDS = {"material", "cost", "factory", "factory_no"}


def validate_materials(fields):
    from jinbankuai.storage.meeting_workflow import WorkflowConflict
    if set(fields) - FIELDS:
        raise WorkflowConflict("未知字段，请显式映射材质、含包装成本及可选工厂/工厂货号")
    result = {k: str(v).strip() for k, v in fields.items() if v is not None}
    if any("\x00" in value for value in result.values()):
        raise WorkflowConflict("资料中含无效控制字符，请核对原文件")
    if not result.get("material") or len(result["material"]) > 256:
        raise WorkflowConflict("材质不能为空且不能超过256字符")
    try:
        cost = Decimal(result.get("cost", ""))
    except InvalidOperation:
        raise WorkflowConflict("含包装成本必须是有效金额")
    if not cost.is_finite() or cost < 0 or cost >= Decimal("1000000000000000") or cost.as_tuple().exponent < -2:
        raise WorkflowConflict("含包装成本不能为负，最多两位小数")
    result["cost"] = str(cost)
    for key, limit in (("factory", 128), ("factory_no", 256)):
        if len(result.get(key, "")) > limit:
            raise WorkflowConflict(f"{key}超过长度限制")
    return result


def parse_table(raw, filename, mapping, row_number, sheet_name=None):
    from jinbankuai.storage.meeting_workflow import WorkflowConflict
    if not raw or len(raw) > MAX_BYTES:
        raise WorkflowConflict("资料文件为空或超过5MB")
    if not isinstance(mapping, dict) or set(mapping) - FIELDS or not {"material", "cost"} <= set(mapping):
        raise WorkflowConflict("请明确指定material、cost的列名映射，可选factory、factory_no")
    if any(not isinstance(v, str) or not v.strip() for v in mapping.values()) or len(set(mapping.values())) != len(mapping):
        raise WorkflowConflict("列映射必须非空且不能重复")
    suffix = Path(filename or "").suffix.lower()
    if suffix == ".csv":
        try:
            rows = list(csv.reader(StringIO(raw.decode("utf-8-sig")), strict=True))
        except (UnicodeError, csv.Error) as exc:
            raise WorkflowConflict("CSV须为UTF-8，文件格式解析失败") from exc
        if sheet_name:
            raise WorkflowConflict("CSV没有工作表，请清除sheet_name")
    elif suffix == ".xlsx":
        from openpyxl import load_workbook
        try:
            with zipfile.ZipFile(BytesIO(raw)) as z:
                if sum(x.file_size for x in z.infolist()) > 40 * 1024 * 1024 or len(z.infolist()) > 2000:
                    raise WorkflowConflict("工作簿解压内容过大")
            wb = load_workbook(BytesIO(raw), read_only=True, data_only=False, keep_links=False)
            try:
                if sheet_name is None and len(wb.sheetnames) != 1:
                    raise WorkflowConflict("多工作表文件必须明确选择sheet_name")
                if sheet_name is not None and sheet_name not in wb.sheetnames:
                    raise WorkflowConflict("所选工作表不存在")
                sheet = wb[sheet_name] if sheet_name else wb[wb.sheetnames[0]]
                if sheet.max_row > 10001 or sheet.max_column > 256:
                    raise WorkflowConflict("最多支持10000条资料、256列")
                rows = [[c.value for c in r] for r in sheet.iter_rows()]
            finally:
                wb.close()
        except WorkflowConflict:
            raise
        except Exception as exc:
            raise WorkflowConflict("XLSX解析失败，请检查文件格式") from exc
    else:
        raise WorkflowConflict("只接受UTF-8 CSV或XLSX资料表")
    if len(rows) > 10001 or not rows or any(len(row) > 256 for row in rows):
        raise WorkflowConflict("资料为空或超出10000行/256列")
    headers = [str(c).strip() if c is not None else "" for c in rows[0]]
    if len([h for h in headers if h]) != len(set(h for h in headers if h)):
        raise WorkflowConflict("表头存在重复列名，不能确定字段对应")
    if row_number < 2 or row_number > len(rows):
        raise WorkflowConflict("请明确选择表头之后的有效资料行")
    if any(v not in headers for v in mapping.values()):
        raise WorkflowConflict("映射列不存在，请核对原表头")
    row = rows[row_number - 1]
    if any(isinstance(value, str) and "\x00" in value for value in [*headers, *row]):
        raise WorkflowConflict("资料中含无效控制字符，请核对原文件")
    fields = {key: row[headers.index(header)] if headers.index(header) < len(row) else None for key, header in mapping.items()}
    if any(isinstance(v, str) and v.startswith("=") for v in fields.values()):
        raise WorkflowConflict("业务资料列必须为确定值，公式请在原软件核算后粘贴为值")
    return validate_materials(fields), {str(i): str(v) if v is not None else None for i, v in enumerate(row)}
