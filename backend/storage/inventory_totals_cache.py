"""Bounded cache for ledger counts and totals keyed by database revision."""
from collections import OrderedDict
from dataclasses import dataclass
from decimal import Decimal
from threading import Lock
from time import monotonic


@dataclass(frozen=True)
class InventoryTotals:
    totals: dict[str, int | Decimal]
    record_ids: tuple[int, ...] | None = None


class InventoryTotalsCache:
    def __init__(self) -> None:
        self._entries: OrderedDict[tuple, tuple[float, InventoryTotals]] = OrderedDict()
        self._lock = Lock()

    def get(self, key: tuple) -> InventoryTotals | None:
        with self._lock:
            entry = self._entries.get(key)
            if entry is None:
                return None
            expires_at, totals = entry
            if expires_at <= monotonic():
                del self._entries[key]
                return None
            self._entries.move_to_end(key)
            return totals

    def put(self, key: tuple, totals: InventoryTotals) -> None:
        with self._lock:
            self._entries[key] = (monotonic() + 120, totals)
            self._entries.move_to_end(key)
            if len(self._entries) > 64:
                self._entries.popitem(last=False)
