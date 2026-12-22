# 进板块升级与验收

本次从 `E:\jinbankuai` 本地已有的 `origin/codex/procurement-8137-20261215` 同步至 `1dac7d4`。保留赫德的登录、页面授权、飞书身份映射、US3 图片读取和单独的进板块数据库配置。前端仍经 `/api/jinbankuai` 代理到后端 `/jinbankuai`。

## 升级数据库

在发布新版代码前备份目标库，核对 `backend/.env` 的 `JINBANKUAI_DATABASE_URL` 和 `JINBANKUAI_SCHEMA`。连接串留空时会回退到主项目的 `DATABASE_URL`。进板块迁移使用独立配置，在项目根目录执行以下 PowerShell 命令。

```powershell
Set-Location -LiteralPath backend
.\.venv\Scripts\python.exe -m alembic -c jinbankuai/alembic.ini current
.\.venv\Scripts\python.exe -m alembic -c jinbankuai/alembic.ini upgrade head
.\.venv\Scripts\python.exe -m alembic -c jinbankuai/alembic.ini current
```

- 赫德原迁移链保留 `0038` 和 `0039`。若当前版本是 `20261211_0039`，本次依次运行 `20261215_0040` 和 `20261218_0041`。最终版本应为 `20261218_0041`。
- `0040` 新增操作回执、商品组申请明细、审批步骤、审核附件四张表。附件原件保存在进板块数据库的 `jbk_demand_file`，买手提报图片仍走 US3。
- `0041` 新增提报负责人和选款标记状态两张表。旧提报默认以原上传人为负责人。两步升级均保留原业务数据，不提供自动删除审批、附件和改派记录的降级操作。
- 使用独立运行账号时，检查其对新增表的权限。迁移会为已存在的 `jinbankuai_app` 角色授权。核对进板块对公共表的只读权限，特别是 `public.cbanner_womens_products` 的 `sku`、`color_code`、`deleted_at` 和 `public.jst_purchase_inbound_daily` 的入库字段。
- 升级后按原方式手动启动前后端。若迁移报缺表、缺列或同名对象冲突，先核对当前库、schema 和版本，避免跳过迁移直接标记版本。

## 授权与设置

业务写入受 `JINBANKUAI_WRITE_ENABLED` 控制。页面可见性仍由赫德控制，采购需求页需有进板块管理权限或单独放行。未配置飞书采购范围时，在赫德用户权限中分配下列功能。

| 页面 | 功能 | 默认规则 |
| --- | --- | --- |
| 运营备货申请 | 提交备货申请 | 保留原 `submit` 授权，默认随 `jinbankuai.view` |
| 运营备货申请 | 查看他人备货申请 | 保留原 `view_all` 授权，默认随 `jinbankuai.manage` |
| 采购需求 | Excel 新增采购需求 | `create` 单独授权，默认仅系统管理员 |
| 采购需求 | 整单初审采购需求 | 沿用原 `review` 授权，默认随 `jinbankuai.manage` |
| 采购需求 | 逐行采购确认 | `confirm` 单独授权，默认仅系统管理员 |

申请人不能初审自己的申请，申请人与送审人均不能终审同一行。请为不同账号分配初审和确认。仅有采购页查看权的账号查看自己的申请，初审人及确认人可查看团队采购记录。旧版逐行审核写入入口已停用，历史结果仍可查，已部分办理的旧申请不会再次整单送审。

### 可选的飞书范围

如需按原项目的飞书部门和岗位限定人员，在 `backend/.env` 配置下表。任一采购范围值非空就会启用通讯录核验。启用前确认已同步在职联系人、部门和职务，按实际使用的飞书应用填写 ID。需要一个有效格式的确认人 ID，缺失或填写多个会关闭对应采购流程的写入。

| 变量 | 含义 |
| --- | --- |
| `JINBANKUAI_STOCKING_OPERATIONS_DEPARTMENT_IDS` | 运营主部门 ID，多个用英文逗号分隔，职务还须匹配 `domain/purchase_access.py` 中的运营岗位，且具备赫德备货提交权 |
| `JINBANKUAI_PURCHASE_PRODUCT_DEPARTMENT_ID` | 商品组部门 ID，匹配主部门或所属部门。初审还须具备赫德初审权 |
| `JINBANKUAI_PURCHASE_CONFIRMER_OPEN_IDS` | 指定一个在职飞书确认人，其身份优先于商品组 |
| `JINBANKUAI_PURCHASE_CREATOR_OPEN_IDS` | 可选，进一步限定商品组 Excel 新增人 |
| `JINBANKUAI_PURCHASE_REVIEWER_OPEN_IDS` | 可选，进一步限定商品组初审人 |
| `JINBANKUAI_PURCHASE_READER_OPEN_IDS` | 可选，指定可查团队采购记录的在职账号 |

启用通讯录核验后，新增和终审由对应飞书身份决定，仍须开通赫德采购需求页面，并遵守显式功能拒绝。只有实际具备初审权、确认权或列入采购只读名单的在职账号可在采购需求页查看团队记录。以下配置独立于上述采购范围。

- `JINBANKUAI_PURCHASE_CREATE_ON_UPLOAD` 默认为 `true`。设为 `false` 时，上传只保存文件及回执，暂不创建待确认记录。
- `JINBANKUAI_BUYER_OWNER_EDITOR_OPEN_IDS` 可填一至两个在职飞书 open_id，用英文逗号分隔。还需有赫德买手提报编辑权。留空或超过两人时无人可以改派。
- `JINBANKUAI_PICKING_PLATFORM_DEPARTMENTS` 可填主部门 ID 到平台名的 JSON 对象，例如 `{"部门ID":"天猫"}`。未配置时按已知平台组名称匹配，未匹配时本人选择。平台归属不授予标记或审批权限。

## 业务验收

1. 用运营账号提交同货号、不同到货日期的两行申请。初审账号在「采购需求」按整份查看，逐行配码合计须等于对应申请量。驳回时填写原因。
2. 另一个具有确认权的账号逐行办理，可核减数量。通过才生成采购需求单号，原始数量与配码快照仍保留。流程止于需求单，未自动创建采购订单。
3. 在「新增采购需求」下载模板，按模板填写尺码数量后上传。商品组直送采购确认。单个文件上限 10 MiB，审核附件一批最多 10 个且合计不超过 20 MiB。
4. 核对买手提报的「已提报」改派、待选款本人取消、资料收集换厂，以及操作日志中人工、自动、历史同步和未知的筛选。
5. 自动同步运行时，仅正可用库存可作为库存上架依据。飞书历史款也可由有首次采购入库时间、正入库数量、已入库且非客退的采购进仓记录结案。
