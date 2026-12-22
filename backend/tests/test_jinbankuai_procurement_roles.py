"""Independent of the database, real contacts, environment variables and picking grants."""
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import HTTPException

from jinbankuai.domain import purchase_access as roles


@pytest.fixture
def settings():
    cfg = SimpleNamespace(jinbankuai_schema="jinbankuai", jinbankuai_write_enabled=True,
                          jinbankuai_purchase_creator_open_ids="", jinbankuai_purchase_reviewer_open_ids="",
                          jinbankuai_purchase_reader_open_ids="", jinbankuai_purchase_confirmer_open_ids="ou_confirm",
                          jinbankuai_purchase_product_department_id="group1",
                          jinbankuai_stocking_operations_department_ids="brand1,stores1")
    with patch.object(roles, "get_settings", return_value=cfg):
        yield cfg


def access(cfg, actor, primary, title=None, departments=None):
    role = roles.directory_role(cfg, actor, primary, departments, title)
    return roles.purchase_access({"open_id": actor, "_directory_purchase_role": role})


def test_departments_and_operators(settings):
    sales = access(settings, "ou_operator", "brand1", "运营店长")
    assert sales.can_stock and not any((sales.create, sales.review, sales.confirm, sales.team))
    group = access(settings, "ou_group", "other", departments=["group1"])
    assert group.create and group.review and group.team and not group.confirm and not group.can_stock
    assert group.can_review(dict(source="stocking_request", status="pending", applicant_open_id="ou_operator"))
    assert not group.can_review(dict(source="manual", status="pending", applicant_open_id="ou_operator"))
    assert not group.can_review(dict(source="stocking_request", status="pending", applicant_open_id="ou_group"))
    for user in (access(settings, "ou_other", "other", "运营店长"),
                 access(settings, "ou_other", "brand1", "中场控"),
                 access(settings, "ou_other", "other", departments=["group2"]),
                 roles.purchase_access({"open_id": "ou_other", "name": "审批员", "picking_role": "product_group"}),
                 roles.purchase_access({"open_id": "dev_test:测试乙", "is_test": True})):
        assert not any((user.can_stock, user.create, user.review, user.confirm, user.team))


def test_confirmation_precedence_and_no_self_approval(settings):
    final = access(settings, "ou_confirm", "group1")
    assert final.confirm and final.team and not (final.create or final.review or final.can_stock)
    row = dict(status="confirming", applicant_open_id="ou_product", submitter_id="ou_product")
    assert final.can_confirm(row)
    assert not final.can_confirm({**row, "status": "pending"})
    for key in ("applicant_open_id", "submitter_id"):
        assert not final.can_confirm({**row, key: "ou_confirm"})
    settings.jinbankuai_write_enabled = False
    assert not access(settings, "ou_confirm", "group1").can_confirm(row)
    assert not access(settings, "ou_staff", "group1").public()["can_create"]
    assert not access(settings, "ou_operator", "brand1", "运营店长").can_stock


@pytest.mark.parametrize("value", ["", "ou_confirm,ou_other", "invalid"])
def test_missing_or_ambiguous_confirmer_fails_closed(settings, value):
    settings.jinbankuai_purchase_confirmer_open_ids = value
    assert not access(settings, "ou_confirm", "group1").confirm
    assert not access(settings, "ou_staff", "group1").review
    assert not access(settings, "ou_operator", "brand1", "运营店长").can_stock


def test_allow_lists_can_only_restrict_the_group(settings):
    settings.jinbankuai_purchase_creator_open_ids = "ou_person"
    settings.jinbankuai_purchase_reviewer_open_ids = "ou_person"
    for user in (access(settings, "ou_person", "other"), access(settings, "ou_else", "group1")):
        assert not user.create and not user.review
        with pytest.raises(HTTPException) as exc:
            user.check_write("create", user.actor)
        assert exc.value.status_code == 403
    actor = access(settings, "ou_person", "group1")
    assert actor.create and actor.review
