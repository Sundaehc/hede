"""Per-line snapshots, archive matching and historical fallback, with no database access."""
from unittest.mock import Mock
from uuid import uuid4

from fastapi import HTTPException
import pytest

from jinbankuai.domain.purchase_sizes import MAX_QUANTITY, normalize_size, validate_sizes, with_ratios
from jinbankuai.storage.purchase_details import archive_styles, read_line_details, snapshot_lines


def test_normalization_order_and_explicit_zero():
    assert normalize_size(" 035.500 ") == "35.5"
    assert normalize_size("0000.00") == "0"
    assert normalize_size("0000000000001234") == "1234"
    assert normalize_size(" xl ") == "XL"
    sizes = validate_sizes([dict(size="36", quantity=0), dict(size="35.50", quantity=30),
                            dict(size="34", quantity=20)], 50)
    assert with_ratios(sizes) == [dict(size="36", quantity=0, ratio=0), dict(size="35.5", quantity=30, ratio=3),
                                  dict(size="34", quantity=20, ratio=2)]
    assert len(validate_sizes([dict(size=str(n), quantity=1) for n in range(32)], 32)) == 32
    assert with_ratios(validate_sizes([dict(size="X", quantity=MAX_QUANTITY)], MAX_QUANTITY))[0]["ratio"] == 1


@pytest.mark.parametrize("label", [None, 42, "", "  ", "x" * 17, "35 36", "+35", "36码", "６", "35.", "x-", "36/37"])
def test_invalid_labels(label):
    with pytest.raises(ValueError):
        normalize_size(label)


@pytest.mark.parametrize("sizes", [None, [], [dict(size="3", quantity=1)] * 33,
                                  [dict(size="XL", quantity=2), dict(size="xl", quantity=0)],
                                  [dict(size="035.50", quantity=1), dict(size="35.5", quantity=1)],
                                  [dict(size="35", quantity=2, ratio=1)], [dict(size="35", quantity=0)],
                                  [dict(size="35", quantity=-1), dict(size="36", quantity=3)],
                                  [dict(size="35", quantity=True), dict(size="36", quantity=1)],
                                  [dict(size="35", quantity=2.0)], [dict(size="35", quantity="2")]])
def test_invalid_distribution(sizes):
    with pytest.raises(ValueError):
        validate_sizes(sizes, 2)


def test_archive_only_strips_an_explicit_unique_suffix():
    db = Mock()
    db.execute.return_value = [("007BK", "BK "), ("009123", "123"), ("ALPHA", None), ("AB", "AB"),
                               ("00700", "99"), ("DUP12", "12"), ("DUP12", "2"), ("EMPTY", " ")]
    goods = [r[0] for r in db.execute.return_value] + ["ABSENT"]
    result = archive_styles(db, goods)
    assert result["007BK"] == "007" and result["009123"] == "009"
    assert all(result.get(code) is None for code in goods[2:])
    assert db.execute.call_count == 1
    assert db.execute.call_args.args[1]["codes"] == list(dict.fromkeys(goods))


def test_failing_second_line_does_not_read_archive_or_use_first_line_total():
    db = Mock()
    rows = [dict(line_no=i, goods_no="007BK", quantity=2) for i in (1, 2)]
    with pytest.raises(HTTPException) as exc:
        snapshot_lines(db, rows, [[dict(size="35", quantity=2)], [dict(size="36", quantity=1)]])
    assert exc.value.status_code == 422 and "第 2 行" in exc.value.detail
    db.execute.assert_not_called()


def test_same_goods_same_quantity_snapshot_is_bound_to_source_action_and_original_row():
    db = Mock()
    source, event = uuid4(), uuid4()
    rows = [dict(request_id=source, submission_id=event, line_no=n, goods_no="007BK", quantity=2) for n in (1, 2)]
    db.execute.return_value = [("007BK", "BK")]
    details = snapshot_lines(db, rows, [[dict(size=size, quantity=2)] for size in ("35", "36")])
    assert [item["style_no"] for item in details] == ["007", "007"]
    db.execute.side_effect = [[(source, event, details[::-1])]]
    assert read_line_details(db, rows) == [dict(style_no="007", size_breakdown=[dict(size=s, quantity=2, ratio=1)])
                                           for s in ("35", "36")]
    for change in (dict(line_no=3), dict(goods_no="008BK"), dict(quantity=3), dict(request_id=uuid4()),
                   dict(submission_id=uuid4())):
        db.execute.side_effect = [[(source, event, details)], []]
        assert read_line_details(db, [{**rows[0], **change}]) == [dict(style_no=None, size_breakdown=None)]


def test_missing_style_can_be_read_later_and_old_rows_never_get_invented_sizes():
    db = Mock()
    source, event = uuid4(), uuid4()
    row = dict(request_id=source, submission_id=event, line_no=1, goods_no="007BK", quantity=1)
    db.execute.return_value = []
    details = snapshot_lines(db, [row], [[dict(size="35", quantity=1)]])
    for prior in (None, details):
        db.execute.side_effect = [[(source, event, prior)], [("007BK", "BK")]]
        assert read_line_details(db, [row]) == [dict(style_no="007", size_breakdown=details[0]["size_breakdown"]
                                                     if prior else None)]
        assert details[0]["style_no"] is None
