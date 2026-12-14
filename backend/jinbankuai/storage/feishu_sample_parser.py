"""Recognize fitting/confirmation records in the dedicated confirmation-sample group."""

import json
import re
import unicodedata
from dataclasses import dataclass
from datetime import date

from jinbankuai.storage.feishu_sample_source import SampleMessage

FACTORY_LABEL = r"(?:厂家|工厂|供应商)(?:货号|款号|编号)|厂货号|厂款号"
STYLE_LABEL = r"(?:公司|内部|正式|商品|成品)货号|正式款号"
ANY_LABEL = r"货号|款号"
RESULT_LABEL = r"试穿(?:次数|结果|结论)?|签署确认样|签样(?:结果)?|确认样(?:结果|结论)?|确认结果|结论"
FIELDS = (rf"{FACTORY_LABEL}|{STYLE_LABEL}|{ANY_LABEL}|{RESULT_LABEL}|品牌|厂家(?:名称)?|工厂(?:名称)?|"
          r"供应商(?:名称)?|颜色|色号|要求|修改要求|备注|时间|日期")
FIELD = re.compile(rf"(?<![\u4e00-\u9fff])(?P<label>{FIELDS})\s*[:=][ \t]*")
CODE = re.compile(r"[A-Z0-9]+(?:[._-][A-Z0-9]+)*", re.IGNORECASE | re.ASCII)
DAY = re.compile(r"(?<!\d)(?:(20\d{2})[.年/-])?(\d{1,2})[.月/-](\d{1,2})日?(?!\d)")
SEPARATOR = re.compile(r"[、,，/;；|+& \t]+")
BRIEF_FACTORY = re.compile(
    r"^(?:(?P<brand>[\u4e00-\u9fff]{2,12})\s*[: ]\s*)?"
    r"(?P<factory>[\u4e00-\u9fff·]+(?:\([\u4e00-\u9fff]+\))?)\s*[: ]\s*(?=[A-Za-z0-9])"
)

PASS = re.compile(
    r"(?:(?:已)?通过(?:了)?|(?:试穿)?合格|已签(?:署|样)?|签样完成|确认完成|"
    r"(?:试穿|确认样|签样)\s*OK)(?=$|[\s.,;；、。()!])", re.I
)
INVALIDATED = re.compile(
    r"(?:不|未|没|没有|尚未|未获|暂缓|暂不|还没|并未|不建议)(?:能|有)?(?:通过|合格|签(?:署|样)|确认)|"
    r"通不过|不予通过|需(?:要)?(?:重新|再次)试穿|返工后再(?:确认|试穿)|撤销|作废|取消确认|不作准|不算数"
)
NOT_PASS = re.compile(
    INVALIDATED.pattern + r"|"
    r"待(?:确认|试穿|签样)|未试穿|需(?:要)?试穿|"
    r"(?:是否|尚不确定(?:是否)?|等(?:待)?|预计|计划|争取)(?:能否|会|可以|再次|第二次|第三次)?(?:通过|试穿|签样|确认)|"
    r"(?:预计|预期|打算|目标|计划|有望|争取|希望|如果|假如|要是|若|能否|能不能|看能不|不确定)"
    r"[^。;；\n?？]{0,20}(?:通过|合格|签样|签署|确认样)|"
    r"通过[之以]?后|通过(?:了)?[吗么]|是否合格"
)
RESULT_WORD = re.compile(r"试穿|签署确认样|签样|确认样")
BRIEF_CHANGE = re.compile(r"加色|改(?:版|绒|色|里|皮|材质|款|为)|转厂|转工厂|换厂|补单|翻单|返单|复单|加单|重复下单")
REORDER = re.compile(r"补单|翻单|返单|复单|加单|转厂|转工厂|换厂")
VARIANT_RECORD = re.compile(r"(?:加色|改版|改色|改绒|改里)[^。\n;；]{0,16}(?:确认样|签样)")


@dataclass(frozen=True)
class SampleClaim:
    codes: tuple[str, ...]
    code_kind: str                  # factory / style / either
    format: str                     # explicit_result / brief_confirmation / pending
    decision: str                   # pass / hold / review
    brand: str | None = None
    factory: str | None = None
    colors: str | None = None
    conclusion: str = ""
    notes: str | None = None
    reported_day: date | None = None
    invalidates_prior: bool = False


def _normalize(value):
    value = unicodedata.normalize("NFKC", value or "")
    return re.sub(r"[\x00\u200b\ufeff\ud800-\udfff]", "", value).strip()


def normalize_code(value):
    value = _normalize(value).upper()
    if (3 <= len(value) <= 64 and CODE.fullmatch(value) and any(ch.isdigit() for ch in value)
            and (not value.isdecimal() or len(value) >= 4) and not DAY.fullmatch(value)):
        return value
    return None


def normalize_factory(value):
    value = re.sub(r"\s+", "", _normalize(value)).casefold()
    # 供应商目录在「歌典（千百度女鞋）」等名称后加品牌，不把厂名做模糊匹配。
    return re.sub(r"\((?:千百度(?:女鞋)?)\)$", "", value)


def message_text(message: SampleMessage) -> str:
    if message.msg_type not in ("text", "post"):
        return ""
    try:
        body = json.loads(message.content)
    except (ValueError, RecursionError):
        return ""
    if not isinstance(body, dict):
        return ""
    if message.msg_type == "text":
        return _normalize(body["text"]) if isinstance(body.get("text"), str) else ""
    title = body.get("title")
    rows = body.get("content")
    if not isinstance(rows, list):
        rows = body.get("content_v2")
    parts = [title] if isinstance(title, str) else []
    if isinstance(rows, list):
        for row in rows:
            if isinstance(row, list):
                parts.append("".join(item["text"] for item in row
                                     if isinstance(item, dict) and item.get("tag") == "text"
                                     and isinstance(item.get("text"), str)))
    return _normalize("\n".join(parts))


def _take_codes(value):
    """Leading exact codes only; a nearby token in a message is not a style identity."""
    value = value.strip()
    codes = []
    while m := CODE.match(value):
        if value[m.end():m.end() + 1] in (".", "_", "-"):
            return (), value
        if not (code := normalize_code(m[0])):
            break
        codes.append(code)
        if len(codes) > 16:
            return (), value
        value = value[m.end():]
        if not (separator := SEPARATOR.match(value)):
            break
        value = value[separator.end():]
    return tuple(dict.fromkeys(codes)), value.strip()


def _field_items(text):
    matches = list(FIELD.finditer(text))
    for i, match in enumerate(matches):
        end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
        yield match["label"], text[match.end():end].strip()


def _reported_day(text, message_day):
    if message_day is None or not (item := DAY.search(text)):
        return None
    year, month, day = map(int, (item[1] or message_day.year, item[2], item[3]))
    if item[1] is None and message_day.month == 1 and month == 12:
        year -= 1
    try:
        return date(year, month, day)
    except ValueError:
        return None


def _first_line(text):
    return text.splitlines()[0].strip() if text else ""


def _attempt_day(segments, before, position, message_day):
    # A date on a preceding parenthesized attempt does not date this result.
    lead = re.split(r"[)；\n]", segments[before:position])[-1]
    matches = list(DAY.finditer(lead))
    return _reported_day(matches[-1][0], message_day) if matches else None


def _short_claim(text, message_day):
    # 样品组里常见「厂家：货号 确认样 8-3」「货号、货号 9-4 确认样」。
    title = re.sub(r"\s+", " ", text).strip()
    if not title or len(title) > 240:
        return None
    m = BRIEF_FACTORY.match(title)
    factory = m["factory"] if m else None
    brand = m["brand"] if m else None
    codes, conclusion = _take_codes(title[m.end():] if m else title)
    return _brief_result(codes, "either", conclusion, factory, message_day, brand=brand)


def _brief_result(codes, code_kind, conclusion, factory, message_day, *, brand=None):
    if not codes or not conclusion:
        return None
    reported = _reported_day(conclusion, message_day)
    if BRIEF_CHANGE.search(conclusion) and RESULT_WORD.search(conclusion):
        return SampleClaim(codes, code_kind, "variant_confirmation", "review", brand=brand, factory=factory,
                           conclusion=conclusion, reported_day=reported)
    if NOT_PASS.search(conclusion):
        return SampleClaim(codes, code_kind, "pending", "hold", brand=brand, factory=factory,
                           conclusion=conclusion, reported_day=reported,
                           invalidates_prior=bool(INVALIDATED.search(conclusion)))
    if not RESULT_WORD.search(conclusion):
        return None
    if "?" in conclusion or re.search(r"是否|请(?:确认|试穿|签)|等通知|安排|麻烦|发一下|拍照样", conclusion):
        return None
    direct = bool(PASS.search(conclusion))
    published = bool(re.search(r"确认样(?:\b|$|[\s、,。.()0-9]|(?:已)?确认)", conclusion))
    if direct or published:
        return SampleClaim(codes, code_kind, "brief_confirmation", "pass", brand=brand, factory=factory,
                           conclusion=conclusion, reported_day=reported)
    return None


def parse_sample(message: SampleMessage, *, message_day: date | None = None) -> SampleClaim | None:
    text = message_text(message)
    if not text:
        return None
    items = list(_field_items(text))
    fields = {}
    for label, value in items:
        if value not in fields.setdefault(label, []):
            fields[label].append(value)
    matches = [(k, v, label) for label, expr in (("factory", FACTORY_LABEL), ("style", STYLE_LABEL), ("either", ANY_LABEL))
               for k, v in fields.items() if re.fullmatch(expr, k)]
    if not matches:
        return _short_claim(text, message_day)
    if len(matches) != 1 or len(matches[0][1]) != 1:
        return None  # 不猜一条消息中不同段落的货号和结论应如何配对。
    _, (value,), code_kind = matches[0]
    codes, rest = _take_codes(value)
    if not codes:
        return None
    factory = {_first_line(f) for k, values in fields.items()
               if re.fullmatch(r"(?:厂家|工厂|供应商)(?:名称)?", k) for f in values if f}
    brand = {_first_line(b) for b in fields.get("品牌", []) if b}
    if len(factory) > 1 or len(brand) > 1:
        return None
    factory = next(iter(factory), None)
    brand = next(iter(brand), None)
    colors = _first_line((fields.get("颜色") or fields.get("色号") or [""])[0])[:120] or None
    notes = "\n".join(s for k in ("要求", "修改要求", "备注") for s in fields.get(k, []) if s)[:1600] or None
    day = _reported_day(" ".join(fields.get("时间", []) + fields.get("日期", [])), message_day)
    results = [value for label, value in items if re.fullmatch(RESULT_LABEL, label)]
    segments = "；".join(results)
    context = (_first_line(text), segments, rest, notes or "")
    if any(REORDER.search(item) or VARIANT_RECORD.search(item) for item in context):
        return SampleClaim(codes, code_kind, "variant_confirmation", "review", brand, factory, colors,
                           (segments or rest)[:720], notes, day)
    comments = " ".join(fields.get("备注", []))
    comment_hold = NOT_PASS.search(comments)
    if not results and (brief := _brief_result(codes, code_kind, rest, factory, message_day)):
        return SampleClaim(codes, code_kind, "pending" if comment_hold else brief.format,
                           "hold" if comment_hold else brief.decision, brand, factory, colors,
                           brief.conclusion, notes, day or brief.reported_day,
                           brief.invalidates_prior or bool(INVALIDATED.search(comments)))
    # 通过与否按试穿/签样区的实际结论判断。旧次未通过、后次通过是一条通过记录。
    # Negative spans consume their own '通过', so '不通过' is never its own positive.
    signals = list(re.finditer(rf"(?P<hold>{NOT_PASS.pattern})|(?P<passed>{PASS.pattern})", segments, re.I))
    explicit = (signals and signals[-1].lastgroup == "passed" and "?" not in segments
                and not (any(m.lastgroup == "hold" for m in signals[:-1])
                         and not re.search(r"(?:第[二三四五六七八九十2-9]次|复试|复穿|返工.{0,12}通过)",
                                           segments[signals[0].end():])))
    if explicit and not comment_hold:
        # If one message lists multiple dated passes, retain the first one after its last failed attempt.
        last_hold = max((i for i, match in enumerate(signals) if match.lastgroup == "hold"), default=-1)
        dates = [_attempt_day(segments, signals[i - 1].end() if i else 0, signals[i].start(), message_day)
                 for i in range(last_hold + 1, len(signals))]
        day = min((value for value in dates if value is not None), default=day)
        return SampleClaim(codes, code_kind, "explicit_result", "pass", brand, factory, colors,
                           segments[:720], notes, day)
    if results or NOT_PASS.search(rest) or comment_hold:
        rejected = list(INVALIDATED.finditer(segments))
        if rejected and not INVALIDATED.search(comments):
            last = rejected[-1]
            day = _attempt_day(segments, rejected[-2].end() if len(rejected) > 1 else 0,
                               last.start(), message_day) or day
        return SampleClaim(codes, code_kind, "pending", "hold", brand, factory, colors,
                           (segments or rest)[:720], notes, day,
                           invalidates_prior=any(INVALIDATED.search(item) for item in (segments, rest, comments)))
    return SampleClaim(codes, code_kind, "requirements_only", "review", brand, factory, colors,
                       notes=notes, reported_day=day)
