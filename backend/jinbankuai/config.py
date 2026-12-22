from functools import lru_cache
import json
import os
from pathlib import Path

from dotenv import dotenv_values
from pydantic import BaseModel, Field, field_validator


class Settings(BaseModel):
    """从 .env 读取，不把密码写进代码。"""

    # 业务库（中台 commodity_department）
    database_url: str = Field(default="", repr=False)
    jinbankuai_data_dir: Path = Path(__file__).resolve().parents[1] / "outputs" / "jinbankuai"
    jinbankuai_user_open_ids: dict[int, str] = Field(default_factory=dict, repr=False)
    jinbankuai_feishu_tenant_key: str = ""

    # 飞书应用（旧，「影刀连接飞书表格」）：多维表读写、wiki 读取。
    # 这两个名字同时被本机其他项目使用，值来自系统环境变量。
    feishu_app_id: str = ""
    feishu_app_secret: str = ""
    # 飞书应用（新，「进销存利」）：网页登录、通讯录/部门、机器人通知、指定群取证。
    jbk_feishu_app_id: str = ""
    jbk_feishu_app_secret: str = ""
    # 飞书网页登录：重定向地址和登录后回跳的前端地址，正式域名定了改 .env
    feishu_redirect_uri: str = "http://127.0.0.1:3001/api/auth/feishu/callback"
    web_base_url: str = "http://127.0.0.1:3001"
    session_secret: str = ""
    jbk_test_session_secret: str = ""
    # 只有这个飞书账号可以查看全员待办及切换到其他人员的视角。
    jinbankuai_task_all_viewer_open_id: str = ""
    jinbankuai_picking_roles_enabled: bool = False
    # 备货按指定部门的运营岗位，采购按指定商品组，确认仅限一个在职飞书账号。
    jinbankuai_stocking_operations_department_ids: str = ""
    jinbankuai_purchase_product_department_id: str = ""
    # 配置个人名单时进一步收窄商品组的对应操作，不能为组外人员开权。
    jinbankuai_purchase_creator_open_ids: str = ""
    jinbankuai_purchase_reviewer_open_ids: str = ""
    jinbankuai_purchase_confirmer_open_ids: str = ""
    jinbankuai_purchase_reader_open_ids: str = ""
    jinbankuai_purchase_create_on_upload: bool = True
    # 仅指定审批人拥有选款同意权限，其余有效登录账号负责需求或专供标记。
    jinbankuai_picking_product_group_open_ids: str = ""
    # 飞书主部门 ID → 选款平台。仅用于显示和核对归属，不授予标记或审批权限。
    jinbankuai_picking_platform_departments: dict[str, str] = Field(default_factory=dict)
    # 仅配置在职账号可改派已提报记录。未配置时无人可以改派。
    jinbankuai_buyer_owner_editor_open_ids: str = ""

    @property
    def active_session_secret(self) -> str:
        if self.jinbankuai_schema == "jinbankuai_test":
            return self.jbk_test_session_secret
        return self.session_secret

    # 牌板写入开关：默认关闭，数据以飞书为准；打开后系统内的推进/批量操作才生效
    jinbankuai_write_enabled: bool = False
    # 飞书和系统都有同一个款时，节点字段以谁为准。
    # 现在飞书永远赢（用户 2026-11-10 口径）；将来飞书弃用后改成 false，
    # 变成「系统写过就不再让飞书覆盖」。
    jinbankuai_feishu_wins: bool = True
    # 定时同步：主档/任务、选款、通讯录，每小时一次
    jinbankuai_sync_enabled: bool = False
    # 只有正式库中的主动订阅者可接收机器人私聊。
    jinbankuai_personal_notifications_enabled: bool = False
    # 07A 试穿/签署确认样的专用群；未配置时只保留人工入口。
    jinbankuai_sample_feishu_chat_id: str = ""
    # 由 Windows 后台任务接管时，不在全量同步中重复轮询确认样。
    jinbankuai_sample_feishu_external_scheduler: bool = False
    # 旧飞书收件工具配置。站内上传不依赖这些设置。
    jinbankuai_materials_feishu_group_url: str = ""
    jinbankuai_materials_feishu_chat_id: str = ""
    jinbankuai_materials_feishu_since: str = ""
    jinbankuai_catalog_generator_dir: str = ""
    # 用户 2026-11-20：参考目录检查项目，完成目录存在本货号目录即完成视觉大环节。
    jinbankuai_detail_completed_dir: str = (
        r"\\192.168.10.229\千百度女鞋图片\千百度女鞋\温州千百度女鞋摄影\完成"
    )
    # 用户 2026-11-23：两个视觉完成目录任一命中即可，逐行配置其它目录。
    jinbankuai_detail_extra_completed_dirs: str = (
        r"\\192.168.10.229\千百度女鞋图片\千百度女鞋\温州千百度女鞋摄影\抖音白底\完成"
    )
    # 扫年度/月度/摄影机构/日期/人员下的本款照片，不固定在示例的2026年10月。
    jinbankuai_photography_dir: str = r"\\192.168.10.229\摄影部\千百度女鞋"
    jinbankuai_photo_sample_workbook: str = (
        r"\\192.168.10.229\运营组资料\9商品组（卢嘉诚）\商品分析\千百度女鞋新款样品表\26年千百度女鞋-样品 .xlsx"
    )
    # 参考 feishu_bitable_check：完成目录只查本年和上年；完成判断不取目录人名配置。
    jinbankuai_completion_year_window: int = Field(default=2, ge=1, le=10)
    # QC可选范围：可显式填部门ID（逗号分隔）；空时仅识别通讯录中唯一的「QC组」。
    jinbankuai_qc_department_ids: str = ""

    # 业务表所在 schema。默认 jinbankuai；测试环境用独立 schema 才算真隔离
    # （用户 2026-11-17：不能靠「测试」标记冒充隔离）。
    jinbankuai_schema: str = "jinbankuai"
    # 开发测试登录：只在明确开启时生效，正式环境必须保持 false
    # （用户 2026-11-17：前端同事兼做测试，需要不走飞书的入口）。
    dev_test_login_enabled: bool = False
    # 允许的测试账号名单（逗号分隔）。留空表示开了开关也不放行任何人
    dev_test_accounts: str = ""

    # 商品任务协同表
    feishu_base_app_token: str = "PAzsbFAuGaPpxTs588Dc3ft5nPd"
    feishu_table_style: str = "tblu53CcpywQ0HRc"
    feishu_table_task: str = "tbl558SBx7uJKCj9"
    feishu_table_person: str = "tblNrVCZHlbUX9Ze"

    api_prefix: str = "/api/jinbankuai"
    brand_code: str = "cbn_women_011"
    brand_name: str = "千百度女鞋"

    @field_validator("jinbankuai_user_open_ids")
    @classmethod
    def validate_user_map(cls, value: dict[int, str]) -> dict[int, str]:
        if (len(set(value.values())) != len(value)
                or any(user_id <= 0 or not open_id.startswith("ou_") for user_id, open_id in value.items())):
            raise ValueError("进板块飞书账号映射必须一对一")
        return value

    @field_validator("jinbankuai_schema")
    @classmethod
    def validate_schema(cls, value: str) -> str:
        if value not in {"jinbankuai", "jinbankuai_test"}:
            raise ValueError("进板块 schema 必须指向正式或测试环境")
        return value

    @property
    def buyer_assets_dir(self) -> Path:
        return self.jinbankuai_data_dir / "buyer_assets"

    @property
    def incoming_dir(self) -> Path:
        return self.jinbankuai_data_dir / "incoming"


@lru_cache
def get_settings() -> Settings:
    values = {**dotenv_values(Path(__file__).resolve().parents[1] / ".env"), **os.environ}
    fields = {name: values[name.upper()] for name in Settings.model_fields if values.get(name.upper()) is not None}
    fields["database_url"] = values.get("JINBANKUAI_DATABASE_URL") or values.get("DATABASE_URL") or ""
    fields["session_secret"] = values.get("JINBANKUAI_SESSION_SECRET", "")
    fields.pop("api_prefix", None)
    for key in ("jinbankuai_user_open_ids", "jinbankuai_picking_platform_departments"):
        if key in fields:
            fields[key] = json.loads(fields[key] or "{}")
    return Settings.model_validate(fields)
