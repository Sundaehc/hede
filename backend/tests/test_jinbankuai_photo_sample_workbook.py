"""Shared sample sheet compatibility, using synthetic workbooks only."""
from datetime import datetime
from io import BytesIO
from zipfile import ZipFile

import pytest
from openpyxl import Workbook
from openpyxl.worksheet.filters import SortCondition, SortState
from openpyxl.utils.datetime import CALENDAR_MAC_1904

from jinbankuai.storage import photo_sample_workbook as book

NOW = datetime(2026, 12, 15, 17, tzinfo=book.LOCAL_ZONE)


def sample(tmp_path, ref, *, duplicate=False, other_sheet=False, mac=False):
    path = tmp_path / "sample.xlsx"
    wb = Workbook()
    if mac:
        wb.epoch = CALENDAR_MAC_1904
    if other_sheet:
        wb.active.title = "Other"
        ws = wb.create_sheet()
    else:
        ws = wb.active
    ws.title = book.SHEET
    ws.append([book.SKU_HEADER, book.ARRIVAL_HEADER, book.ARRIVAL_HEADER if duplicate else "备注"])
    ws.append(["0012bk", datetime(2026, 12, 1, 13, 30), 'sortState ref="1:2633"'])
    ws.append(["0023RD", "2026-12-03", None])
    ws.append(["0045AB", None, None])
    ws.append(["0056AB", "2026-12-31", None])
    ws.auto_filter.ref = "A1:C5"
    ws.auto_filter.sortState = SortState(ref="A1:XFD5", sortCondition=[SortCondition(ref="A2:A5")])
    src = BytesIO()
    wb.save(src)
    wb.close()
    with ZipFile(src) as original, ZipFile(path, 'w') as destination:
        for name in original.namelist():
            value = original.read(name)
            if name.startswith('xl/worksheets/sheet'):
                value = value.replace(b'ref="A1:XFD5"', b'ref="' + ref + b'"')
            destination.writestr(name, value)
    return path


@pytest.mark.parametrize('ref', [b'1:5', b'$1:$5', b'1:2633', b'A1:XFD5'])
@pytest.mark.parametrize('other_sheet,mac', [(False, False), (True, True)])
def test_row_sort_is_metadata(tmp_path, ref, other_sheet, mac):
    path = sample(tmp_path, ref, other_sheet=other_sheet, mac=mac)
    original = path.read_bytes()
    result = book.read_arrivals(path, now=NOW)
    assert result == {
        '0012BK': [book.Arrival(2, '0012BK', datetime(2026, 12, 1, 13, 30, tzinfo=book.LOCAL_ZONE), 'datetime')],
        '0023RD': [book.Arrival(3, '0023RD', datetime(2026, 12, 3, tzinfo=book.LOCAL_ZONE), 'date')],
        '0045AB': [], '0056AB': [],
    }
    assert path.read_bytes() == original


@pytest.mark.parametrize('ref', [b'0:8', b'5:1', b'1:1048577', b'bad-ref'])
def test_other_invalid_sort_references_are_not_hidden(tmp_path, ref):
    with pytest.raises(ValueError):
        book.read_arrivals(sample(tmp_path, ref), now=NOW)


def test_duplicate_headers_still_fail(tmp_path):
    with pytest.raises(ValueError, match='须有唯一'):
        book.read_arrivals(sample(tmp_path, b'1:5', duplicate=True), now=NOW)


def test_preserve_other_attributes_and_sort_conditions():
    xml = b"<x:sortState a='1:8' ref='3:8'><sortCondition ref='1:8'/></x:sortState>"
    assert book._ROW_SORT.sub(book._expand_sort, xml) == xml.replace(b"ref='3:8'", b"ref='A3:XFD8'")


def test_changed_while_reading_is_rejected(tmp_path, monkeypatch):
    path = sample(tmp_path, b'1:5')
    original = book._read_sample_sheet

    def modified(*args):
        result = original(*args)
        with path.open('ab') as stream:
            stream.write(b'changed')
        return result

    monkeypatch.setattr(book, '_read_sample_sheet', modified)
    with pytest.raises(ValueError, match='读取期间'):
        book.read_arrivals(path, now=NOW)
