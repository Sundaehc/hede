"""Read arrival evidence by SKU from the shared sample workbook."""

from collections import defaultdict
from copy import copy
from dataclasses import dataclass
from datetime import date, datetime, time
from io import BytesIO
from pathlib import Path
import re
from zoneinfo import ZoneInfo

from openpyxl import load_workbook
from openpyxl.utils.datetime import from_excel


SHEET = "千百度女鞋传统渠道和大盘"
SKU_HEADER = "原始货号"
ARRIVAL_HEADER = "拍照样是否已到"
LOCAL_ZONE = ZoneInfo("Asia/Shanghai")
COLOR_SUFFIX = re.compile(r"[A-Z0-9]{2}")
DATE_TEXT = re.compile(
    r"(?P<year>\d{4})[-/.年](?P<month>\d{1,2})[-/.月](?P<day>\d{1,2})日?"
    r"(?:[ T](?P<hour>\d{1,2}):(?P<minute>\d{2})(?::(?P<second>\d{2}))?)?"
)


@dataclass(frozen=True)
class Arrival:
    row: int
    sku: str
    at: datetime
    precision: str


def _arrival(value, epoch, now):
    if isinstance(value, str):
        match = DATE_TEXT.fullmatch(value.strip())
        if not match:
            return None
        fields = {key: int(part) for key, part in match.groupdict().items() if part is not None}
        try:
            at = datetime(**fields, tzinfo=LOCAL_ZONE)
        except ValueError:
            return None
        precision = "datetime" if "hour" in fields else "date"
    else:
        if type(value) in (int, float):
            try:
                value = from_excel(value, epoch)
            except (ValueError, OverflowError):
                return None
        if isinstance(value, datetime):
            at = value.replace(tzinfo=LOCAL_ZONE)
            precision = "datetime" if value.time() != time.min else "date"
        elif isinstance(value, date):
            at = datetime.combine(value, time.min, LOCAL_ZONE)
            precision = "date"
        else:
            return None
    if at.year < 2000 or at > now:
        return None
    return at, precision


def _columns(sheet):
    headers = next(sheet.iter_rows(max_row=1, values_only=True), ())
    columns = {}
    for label in (SKU_HEADER, ARRIVAL_HEADER):
        matches = [number for number, header in enumerate(headers, 1)
                   if isinstance(header, str) and header.strip() == label]
        if len(matches) != 1:
            raise ValueError(f"工作表「{SHEET}」须有唯一的「{label}」列")
        columns[label] = matches[0]
    return columns


# Some sheet editors serialize all-column sort metadata as e.g. ref="1:2633".
# openpyxl accepts the equivalent A1:XFD2633 range. Never reinterpret cell values,
# other XML attributes, invalid row bounds, or an arbitrary parsing failure.
_ROW_SORT = re.compile(
    rb"""(<(?:[\w.-]+:)?sortState\b[^<>]*?\sref\s*=\s*)(["'])\$?([1-9]\d{0,6}):\$?([1-9]\d{0,6})\2"""
)


def _expand_sort(match):
    prefix, quote, start, end = match.groups()
    if int(start) > int(end) or int(end) > 1_048_576:
        return match[0]
    return prefix + quote + b"A" + start + b":XFD" + end + quote


def _read_variants(sheet, epoch, now):
    variants = defaultdict(list)
    columns = _columns(sheet)
    sku_col, arrival_col = columns[SKU_HEADER], columns[ARRIVAL_HEADER]
    rows = sheet.iter_rows(min_row=2, max_col=max(columns.values()), values_only=True)
    for number, row in enumerate(rows, 2):
        raw_code = row[sku_col - 1]
        if not isinstance(raw_code, (str, int)) or isinstance(raw_code, bool):
            continue
        sku = str(raw_code).strip().upper()
        if not sku:
            continue
        value = _arrival(row[arrival_col - 1], epoch, now)
        entries = variants[sku]
        if value is not None:
            entries.append(Arrival(number, sku, *value))
    return variants


def _read_sample_sheet(sheet, epoch, now):
    try:
        return _read_variants(sheet, epoch, now)
    except ValueError as exc:
        if not str(exc).startswith("Value does not match pattern"):
            raise
        # Only the target worksheet is retried in memory. Keep the read-only reader's
        # shared strings, formats and epoch. Do not patch the process or rewrite the file.
        with sheet._get_source() as xml:
            raw = xml.read()
        fixed = _ROW_SORT.sub(_expand_sort, raw)
        if fixed == raw:
            raise
        retry = copy(sheet)
        retry._get_source = lambda: BytesIO(fixed)
        # The filter may follow the last data row. Rebuild the result from scratch.
        return _read_variants(retry, epoch, now)


def read_arrivals(path: Path, *, now: datetime):
    """Load only cell data. The workbook can contain hundreds of MB of images."""
    before = path.stat()
    with path.open("rb") as source:
        workbook = load_workbook(source, read_only=True, data_only=True, keep_links=False)
        try:
            if SHEET not in workbook.sheetnames:
                raise ValueError(f"样品表缺少工作表「{SHEET}」")
            variants = _read_sample_sheet(workbook[SHEET], workbook.epoch, now)
        finally:
            workbook.close()
    after = path.stat()
    if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
        raise ValueError("读取期间样品表有更新，本次未结算")
    return variants


def match_arrivals(variants, styles_by_code):
    """Prefer exact codes; a colour SKU may otherwise end in exactly two extra characters."""
    matched = defaultdict(dict)
    for sku, entries in variants.items():
        target = sku
        if sku not in styles_by_code and COLOR_SUFFIX.fullmatch(sku[-2:]):
            target = sku[:-2]
        style_ids = styles_by_code.get(target, ())
        if len(style_ids) == 1:
            matched[style_ids[0]][sku] = entries
    return matched


def complete_arrivals(variants):
    confirmed = []
    for sku in sorted(variants):
        entries = variants[sku]
        dates = {(entry.at, entry.precision) for entry in entries}
        if len(dates) != 1:
            return None
        confirmed.append(entries[0])
    return confirmed or None
