"""Server-side purchase capabilities. A picking grant is not a purchase approval grant."""
from dataclasses import dataclass
from fastapi import HTTPException
from jinbankuai.config import get_settings


@dataclass(frozen=True)
class PurchaseAccess:
    actor: str
    stocking: bool
    create: bool
    review: bool
    confirm: bool
    team: bool
    writable: bool

    @property
    def can_stock(self):
        return self.stocking and self.writable

    def public(self):
        # Ordinary staff retain their existing stocking reads. New private lists are scoped to their own requests.
        return dict(can_create=self.create and self.writable, can_filter=True, can_read_reviews=True,
                    can_read_confirmations=True, can_read_orders=True)

    def check_write(self, flag: str, expected: str):
        if not self.writable or not getattr(self, flag):
            raise HTTPException(403, "未获该采购操作授权或业务写入已关闭")
        if self.actor != expected:
            raise HTTPException(409, "登录账号已变化，请回到原账号核对")

    def can_review(self, row):
        return (self.review and self.writable and self.actor != row["applicant_open_id"]
                and row["source"] == "stocking_request" and row["status"] == "pending")

    def can_confirm(self, row):
        return (self.confirm and self.writable and row["status"] == "confirming"
                and self.actor not in (row["applicant_open_id"], row["submitter_id"]))


# Exact Feishu job titles in the approved brand/channel departments. Picking permissions
# have a catch-all operations fallback and must never be used for procurement writes.
OPERATIONS_TITLES = frozenset({"运营店长", "天猫运营助理", "推广运营", "爆款运营", "单店运营", "商品卡运营", "商品运营"})


def _ids(value):
    return {item.strip() for item in value.split(",") if item.strip()}


def directory_role(settings, actor, primary, departments, title):
    """Use current verified directory membership, never a display name or a browser claim."""
    if settings.jinbankuai_schema != "jinbankuai" or not actor.startswith("ou_"):
        return None
    confirmers = _ids(settings.jinbankuai_purchase_confirmer_open_ids)
    if len(confirmers) != 1 or not next(iter(confirmers)).startswith("ou_"):
        return None
    if actor in confirmers:
        return "confirmation"
    group = settings.jinbankuai_purchase_product_department_id.strip()
    if group and (primary == group or (isinstance(departments, list) and group in departments)):
        return "product"
    if primary in _ids(settings.jinbankuai_stocking_operations_department_ids) and title in OPERATIONS_TITLES:
        return "operations"
    return None


def purchase_access(user):
    if "_purchase_access" in user:
        return user["_purchase_access"]
    settings = get_settings()
    actor = user["open_id"]
    role = None
    team_read = False
    if settings.jinbankuai_schema == "jinbankuai_test" and settings.dev_test_login_enabled and user.get("is_test"):
        role = {"dev_test:测试甲": "operations", "dev_test:测试乙": "product", "dev_test:测试丙": "confirmation"}.get(actor)
        create = review = role == "product"
    elif settings.jinbankuai_schema == "jinbankuai" and actor.startswith("ou_") and not user.get("is_test"):
        role = user.get("_directory_purchase_role")
        creators = _ids(settings.jinbankuai_purchase_creator_open_ids)
        reviewers = _ids(settings.jinbankuai_purchase_reviewer_open_ids)
        create = role == "product" and (not creators or actor in creators)
        review = role == "product" and (not reviewers or actor in reviewers)
        team_read = actor in _ids(settings.jinbankuai_purchase_reader_open_ids)
    else:
        create = review = False
    confirm = role == "confirmation"
    return PurchaseAccess(actor, role == "operations", create, review, confirm, review or confirm or team_read,
                          settings.jinbankuai_write_enabled)
