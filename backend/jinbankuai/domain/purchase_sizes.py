"""Both product-group entry points use the original line quantity, in pairs."""
from math import gcd
import re

MAX_SIZES = 32
MAX_QUANTITY = 2_147_483_647


def normalize_size(value: str) -> str:
    """Use a decimal string, never a float, for labels such as 35.5."""
    label = value.strip() if isinstance(value, str) else ""
    if not 1 <= len(label) <= 16 or not re.fullmatch(r"[A-Za-z]+|[0-9]+(?:\.[0-9]+)?", label):
        raise ValueError("尺码须为 1 至 16 位数字、小数或英文字母，例如 36、35.5、XL")
    if label.isalpha():
        return label.upper()
    whole, _, fraction = label.partition(".")
    fraction = fraction.rstrip("0")
    return (whole.lstrip("0") or "0") + ("." + fraction if fraction else "")


def validate_sizes(entries: list[dict], quantity: int) -> list[dict]:
    """Retain display order and explicit zeros. Missing amounts are never allocated."""
    if not isinstance(entries, list) or not 1 <= len(entries) <= MAX_SIZES:
        raise ValueError(f"请填写 1 至 {MAX_SIZES} 个尺码的双数")
    if type(quantity) is not int or not 1 <= quantity <= MAX_QUANTITY:
        raise ValueError("申请数量须为正整数")
    values = {}
    for entry in entries:
        if not isinstance(entry, dict) or set(entry) != {"size", "quantity"}:
            raise ValueError("每个尺码只填写尺码和双数")
        label = normalize_size(entry["size"])
        if label in values:
            raise ValueError(f"尺码 {label} 重复，请合并后再提交")
        pairs = entry["quantity"]
        if type(pairs) is not int or not 0 <= pairs <= MAX_QUANTITY:
            raise ValueError(f"尺码 {label} 的双数须为 0 至 {MAX_QUANTITY} 的整数")
        values[label] = pairs
    total = sum(values.values())
    if total != quantity:
        raise ValueError(f"配码合计 {total} 双，须等于本行申请数量 {quantity} 双")
    return [{"size": size, "quantity": pairs} for size, pairs in values.items()]


def with_ratios(sizes: list[dict]) -> list[dict]:
    """The reduced integer ratio describes the requested pairs, even after a partial approval."""
    divisor = gcd(*(item["quantity"] for item in sizes))
    return [{**item, "ratio": item["quantity"] // divisor} for item in sizes]
