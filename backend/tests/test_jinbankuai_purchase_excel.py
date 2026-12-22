"""内存样例验证采购新增和审核附件共用的文件契约。"""

from datetime import date, datetime
from io import BytesIO
from zipfile import ZipFile, ZIP_DEFLATED

from fastapi import HTTPException
from openpyxl import load_workbook
from PIL import Image
import pytest

from jinbankuai.storage.purchase_excel import (
    MAX_FILE_BYTES, excel_fields, parse_excel, template_bytes, validate_attachment,
)


BASE = (" 000ny88bk ", 75, "2027-01-21", "京东", "活动", " 两批分开备货 ")
ROW = BASE + (0, 25, None, 50)


def workbook(*rows, edit=None):
    book = load_workbook(BytesIO(template_bytes()))
    try:
        for row in rows:
            book.active.append(row)
        if edit:
            edit(book)
        out = BytesIO()
        book.save(out)
        return out.getvalue()
    finally:
        book.close()


def check_error(code, fn, *args):
    with pytest.raises(HTTPException) as error:
        fn(*args)
    assert error.value.status_code == code
    assert error.value.detail


def test_template_round_trip_and_review_attachment():
    raw = workbook(ROW, (None,) * 6, ("000NY88BK", 32, date(2027, 1, 12), "全平台", "新品", "第二批", None, 20, 12))
    result = parse_excel("采购需求.XLSX", raw)
    assert result == [
        dict(goods_no="000NY88BK", quantity=75, expected_arrival_date=date(2027, 1, 21),
             channel="京东", category="活动", description="两批分开备货",
             size_breakdown=[{"size": "34", "quantity": 0}, {"size": "35", "quantity": 25},
                             {"size": "37", "quantity": 50}]),
        dict(goods_no="000NY88BK", quantity=32, expected_arrival_date=date(2027, 1, 12),
             channel="全平台", category="新品", description="第二批",
             size_breakdown=[{"size": "35", "quantity": 20}, {"size": "36", "quantity": 12}]),
    ]
    assert validate_attachment("同模板.xlsx", raw) == result
    assert [f["value"] for f in excel_fields(result)] == [2, 1, 107, "2027-01-12", "2027-01-21"]
    assert [f["value"] for f in excel_fields([])] == [0, 0, 0, None, None]


def test_default_headers_and_size_prompts():
    book = load_workbook(BytesIO(template_bytes()))
    try:
        sheet = book.active
        assert sheet.freeze_panes == "C2"
        assert list(sheet.values) == [("货号", "数量", "期望到货日期", "渠道", "类别", "说明",
                                      "尺码34", "尺码35", "尺码36", "尺码37", "尺码38", "尺码39", "尺码40")]
        assert any("G2" in rule and "AL201" in rule and rule.type == "whole" and rule.allow_blank
                   and rule.formula1 == "0" and "合计" in rule.prompt
                   for rule in sheet.data_validations.dataValidation)
    finally:
        book.close()


def test_legacy_six_column_template_is_attachment_only():
    old = workbook(BASE, edit=lambda b: b.active.delete_cols(7, 7))
    check_error(422, parse_excel, "旧版.xlsx", old)
    assert validate_attachment("旧版.xlsx", old) == [dict(
        goods_no="000NY88BK", quantity=75, expected_arrival_date=date(2027, 1, 21),
        channel="京东", category="活动", description="两批分开备货")]


def test_custom_size_headers_and_order():
    def headers(book):
        book.active["G1"] = "尺码35.5"
        book.active["N1"] = "尺码xl"
    data = workbook(BASE + (5,) + (None,) * 6 + (70,), edit=headers)
    assert parse_excel("明细.xlsx", data)[0]["size_breakdown"] == [
        {"size": "35.5", "quantity": 5}, {"size": "XL", "quantity": 70}]
    one = workbook(BASE + (75,), edit=lambda b: b.active.delete_cols(8, 6))
    assert parse_excel("明细.xlsx", one)[0]["size_breakdown"] == [{"size": "34", "quantity": 75}]


@pytest.mark.parametrize("count", [32, 33])
def test_size_column_limit(count):
    def headers(book):
        for n in range(count):
            book.active.cell(1, n + 7, f"尺码{n + 20}")
    data = workbook(BASE + (None,) * (count - 1) + (75,), edit=headers)
    if count == 32:
        assert parse_excel("明细.xlsx", data)[0]["size_breakdown"] == [{"size": "51", "quantity": 75}]
    else:
        check_error(422, parse_excel, "明细.xlsx", data)


@pytest.mark.parametrize("labels", [
    ("尺码34", "尺码34"), ("尺码34.0", "尺码34"), ("尺码XL", "尺码xl"), ("尺码34", None),
    ("鞋码34", "尺码35"), ("尺码", "尺码35"), ("尺码" + "a" * 17, "尺码35"), ("尺码34", 35),
])
def test_missing_invalid_or_duplicate_header(labels):
    def headers(book):
        book.active["G1"], book.active["H1"] = labels
    data = workbook(ROW, edit=headers)
    with pytest.raises(HTTPException) as error:
        parse_excel("明细.xlsx", data)
    assert error.value.status_code == 422 and "第 1 行" in error.value.detail


@pytest.mark.parametrize("values", [(), (0,), (74,), (76,), ("75",), (-1, 76), (0.5, 74.5), (True, 74),
                                    (2147483648,), ("=1+74",), ("#REF!",), (75,) + (None,) * 6 + (0,)])
def test_invalid_sizes_fail_whole_batch_at_excel_row(values):
    data = workbook(ROW, (), BASE + values)
    for reader in (parse_excel, validate_attachment):
        with pytest.raises(HTTPException) as error:
            reader("明细.xlsx", data)
        assert error.value.status_code == 422 and "第 4 行" in error.value.detail


def test_sizes_must_match_each_line_even_if_total_matches():
    data = workbook(BASE + (74,), BASE + (76,))
    check_error(422, parse_excel, "明细.xlsx", data)


def test_rows_and_limits():
    assert len(parse_excel("明细.xlsx", workbook(*([ROW] * 200)))) == 200
    check_error(422, parse_excel, "明细.xlsx", workbook(*([ROW] * 201)))
    check_error(422, parse_excel, "明细.xlsx", template_bytes())
    check_error(422, parse_excel, "明细.xlsx", workbook(ROW, ("ABC",)))
    check_error(413, parse_excel, "明细.xlsx", b"a" * (MAX_FILE_BYTES + 1))
    check_error(422, parse_excel, "明细.xlsx", b"")
    check_error(415, parse_excel, "明细.xls", workbook(ROW))
    check_error(415, parse_excel, "明细.xlsx", b"not an excel")
    check_error(422, parse_excel, "明细.xlsx", workbook(ROW)[:1000])
    check_error(422, parse_excel, "../明细.xlsx", workbook(ROW))


@pytest.mark.parametrize(("column", "value"), [
    (0, "A"), (0, "A-12"), (0, 1000), (0, "ＡＢＣ１２"), (0, "x" * 65),
    (1, 0), (1, -3), (1, 1.5), (1, True), (1, "12"), (1, 2147483648), (1, "=1+1"),
    (2, datetime(2026, 12, 15, 11)), (2, "2027-02-29"), (2, "20270121"), (2, 47001),
    (3, "未知渠道"), (4, "未知类别"), (5, "  "), (5, "f" * 2001), (5, "#REF!"),
])
def test_bad_row_invalidates_entire_file(column, value):
    row = list(ROW)
    row[column] = value
    raw = workbook(ROW, row)
    check_error(422, parse_excel, "明细.xlsx", raw)
    check_error(422, validate_attachment, "附件.xlsx", raw)


def test_sheet_contract_and_links():
    check_error(422, parse_excel, "明细.xlsx", workbook(ROW, edit=lambda b: b.create_sheet("其他")))
    check_error(422, parse_excel, "明细.xlsx", workbook(ROW, edit=lambda b: setattr(b.active, "title", "其他")))
    check_error(422, parse_excel, "明细.xlsx", workbook(ROW, edit=lambda b: b.active.cell(1, 1, "颜色")))
    check_error(422, parse_excel, "明细.xlsx", workbook(ROW + ("额外字段",)))
    check_error(415, parse_excel, "明细.xlsx", workbook(ROW, edit=lambda b: setattr(
        b.active["F2"], "hyperlink", "https://example.invalid/")))


def test_macro_oversized_and_entity_payloads_rejected():
    for path, body, code in (("xl/vbaProject.bin", b"vba", 415),
                             ("xl/filler.xml", b" " * (24 * 1024 * 1024), 413),
                             ("xl/other.xml", b"<!DOCTYPE a><a/>", 415)):
        data = BytesIO(workbook(ROW))
        with ZipFile(data, "a", compression=ZIP_DEFLATED) as archive:
            archive.writestr(path, body)
        check_error(code, parse_excel, "明细.xlsx", data.getvalue())


@pytest.mark.parametrize(("extension", "fmt"), [("png", "PNG"), ("jpg", "JPEG"), ("jpeg", "JPEG"), ("pdf", "PDF")])
def test_other_review_files(extension, fmt):
    buf = BytesIO()
    Image.new("RGB", (40, 20), "red").save(buf, fmt)
    raw = buf.getvalue()
    assert validate_attachment("附件." + extension, raw) is None
    check_error(415, validate_attachment, "附件." + extension, b"wrong format")
    check_error(415, validate_attachment, "附件." + extension, raw[:32])
    check_error(415, validate_attachment, "附件.exe", raw)
    check_error(415, parse_excel, "需求.xlsx", raw)
