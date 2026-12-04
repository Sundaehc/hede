"""NI products whose cost varies by the gendered size range."""
from __future__ import annotations

from decimal import Decimal, InvalidOperation
import re
from typing import Mapping


GENDER_COSTS_FIELD = "gender_costs"
FEMALE_KEY = "女"
MALE_KEY = "男"
MALE_MIN_SIZE = Decimal("40")
NI_COST_FIELDS = {
    "female_cost": (FEMALE_KEY, "女码出货价"),
    "male_cost": (MALE_KEY, "男码出货价"),
}

# NI's source workbook uses both names for the male price.  The latter is the
# label used by the two NIA2253 rows in the current export.
FEMALE_PRICE_NAME = "工厂进货价"
MALE_PRICE_NAMES = ("男码价格", "预设售价3")
NI_MILLIMETER_TO_EU = {
    str(millimeter): str(eu)
    for millimeter, eu in zip(range(220, 286, 5), range(34, 48))
}


def _decimal(value: object) -> Decimal | None:
    if value in (None, ""):
        return None
    try:
        return Decimal(str(value).replace(",", "").strip())
    except (InvalidOperation, ValueError):
        return None


def normalize_gender_costs(value: object) -> dict[str, Decimal]:
    if not isinstance(value, Mapping):
        return {}
    result: dict[str, Decimal] = {}
    for key in (FEMALE_KEY, MALE_KEY, "female", "male"):
        price = _decimal(value.get(key))
        if price is not None and price.is_finite() and price > 0:
            result[FEMALE_KEY if key in (FEMALE_KEY, "female") else MALE_KEY] = price
    return result


def ni_cost_values(product: Mapping[str, object]) -> dict[str, Decimal | None]:
    extra = product.get("extra_fields")
    stored = extra.get(GENDER_COSTS_FIELD) if isinstance(extra, Mapping) else None
    if isinstance(stored, Mapping):
        costs = normalize_gender_costs(stored)
        return {field: costs.get(key) for field, (key, _) in NI_COST_FIELDS.items()}
    cost = _decimal(product.get("cost"))
    return dict.fromkeys(NI_COST_FIELDS, cost if cost is not None and cost.is_finite() else None)


def store_ni_cost_values(
    product: dict[str, object],
    changes: Mapping[str, Decimal | None],
    *,
    existing: Mapping[str, object] | None = None,
) -> None:
    """Save explicit size prices without changing the legacy single-price column."""
    if not changes:
        return
    base = existing if existing is not None else product
    current_costs = ni_cost_values(base)
    costs = {**current_costs, **changes}
    extra = dict(product.get("extra_fields") or {})
    if costs == current_costs:
        return
    extra[GENDER_COSTS_FIELD] = {
        gender: format(costs[field], "f") if costs[field] is not None else None
        for field, (gender, _) in NI_COST_FIELDS.items()
    }
    product["extra_fields"] = extra


def build_gender_costs(price_rows: Mapping[str, Mapping[str, object]]) -> dict[str, dict[str, Decimal]]:
    """Build only complete, genuinely different female/male price pairs."""
    result: dict[str, dict[str, Decimal]] = {}
    for code, rows in price_rows.items():
        female = _decimal(rows.get(FEMALE_PRICE_NAME))
        male = next((_decimal(rows.get(name)) for name in MALE_PRICE_NAMES if rows.get(name) not in (None, "")), None)
        if female is None or male is None or female == male:
            continue
        result[str(code).strip()] = {FEMALE_KEY: female, MALE_KEY: male}
    return result


def _size_number(text: str) -> Decimal | None:
    if not re.fullmatch(r"\d+(?:\.\d+)?", text):
        return None
    number = Decimal(text)
    if number == number.to_integral_value():
        millimeter_size = NI_MILLIMETER_TO_EU.get(str(int(number)))
        if millimeter_size is not None:
            return Decimal(millimeter_size)
    return number if 0 < number < 100 else None


def gender_for_size(value: object) -> str | None:
    """Return the NI price band for an EU/millimetre size.

    Sizes below 40 use the women's price. Size 40 and above uses the men's
    price. A combined size crossing the boundary needs separate quantities.
    """
    text = re.sub(r"\s+", "", str(value or "")).removesuffix("码")
    combined = re.fullmatch(r"(\d+(?:\.\d+)?)[-~～－—至/／](\d+(?:\.\d+)?)", text)
    if combined:
        start = _size_number(combined.group(1))
        end = _size_number(combined.group(2))
        if start is None or end is None:
            return None
        if max(start, end) < MALE_MIN_SIZE:
            return FEMALE_KEY
        return MALE_KEY if min(start, end) >= MALE_MIN_SIZE else None
    number = _size_number(text)
    if number is None:
        return None
    return FEMALE_KEY if number < MALE_MIN_SIZE else MALE_KEY


def price_for_sizes(gender_costs: object, size_quantities: Mapping[object, object] | None) -> Decimal | None:
    costs = normalize_gender_costs(gender_costs)
    if len(costs) == 2 and costs[FEMALE_KEY] == costs[MALE_KEY]:
        return costs[FEMALE_KEY]
    if not costs or not size_quantities:
        return None
    genders = {
        gender_for_size(size)
        for size, quantity in size_quantities.items()
        if (amount := _decimal(quantity)) is not None and amount.is_finite() and amount != 0
    }
    if len(genders) != 1:
        return None
    gender = next(iter(genders))
    return costs.get(gender) if gender is not None else None


def split_sizes_by_gender(size_quantities: Mapping[object, object]) -> dict[str, dict[str, Decimal]]:
    grouped: dict[str, dict[str, Decimal]] = {FEMALE_KEY: {}, MALE_KEY: {}}
    for size, quantity in size_quantities.items():
        decimal_quantity = _decimal(quantity)
        gender = gender_for_size(size)
        if decimal_quantity is None or not decimal_quantity.is_finite() or decimal_quantity == 0 or gender is None:
            continue
        grouped[gender][str(size)] = decimal_quantity
    return {gender: values for gender, values in grouped.items() if values}
