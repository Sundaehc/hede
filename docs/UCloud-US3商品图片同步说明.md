# UCloud US3 商品图片同步说明

## 功能范围

- 商品图片仍以局域网共享目录为源文件。
- 后端只同步商品档案当前实际引用的图片，避免千百度男女鞋共用目录被重复整目录上传。
- 新增或内容发生变化的图片才会上传，远端已有且本地未变化的图片会跳过。
- US3 上传失败不会删除或修改共享目录中的原图。
- 图片页面地址使用 `/images/serve/{brand}/{path}`。千百度赫锦使用 `cbanner_hejin`，Lee cooper 使用 `lee_cooper`。这两个品牌原先使用品牌编号的图片链接仍可访问。
- 已同步图片由后端生成短期私有签名地址，并让浏览器直接从 US3 读取。
- 尚未同步、同步失败或 US3 未配置时，继续从原共享目录读取。

## US3 目录

| 目录 | 品牌 |
| --- | --- |
| `cbanner_mens/` | 千百度男鞋 |
| `cbanner_womens/` | 千百度女鞋 |
| `cbanner_hejin/` | 千百度赫锦 |
| `yandou/` | 烟斗 |
| `eblan/` | 伊伴 |
| `smiley/` | 笑脸 |
| `ni/` | NI |
| `lee cooper/` | Lee cooper |

系统使用 `cbanner_womens`，不要使用少一个 `s` 的 `cbanner_women`。

千百度赫锦的品牌编号仍为 `supplier_brand_33aa8a0c3b6a`。同步任务将已关联的图片上传到 `cbanner_hejin/`，取图优先使用新目录。新对象尚未同步时，仍可使用同步清单记录的旧对象。按品牌手工补同步时，传入品牌编号：`uv run python -m scripts.sync_product_images_us3 --brand supplier_brand_33aa8a0c3b6a`。

新建品牌首次同步时使用品牌管理中的名称生成目录。英文字母统一小写，保留中文和空格，目录分隔符等特殊字符转换为全角。同名目录加顺序后缀，例如 `lee cooper (2)/`。首次分配的目录保存在同步清单中，供后续上传和读取使用。

## 配置

配置存放在 `backend/.env`，密钥不得提交到 Git：

```env
UCLOUD_US3_PUBLIC_KEY=
UCLOUD_US3_PRIVATE_KEY=
UCLOUD_US3_BUCKET=hede-img
UCLOUD_US3_ENDPOINT=https://hede-img.cn-sh2.ufileos.com

# 以下配置可省略
UCLOUD_US3_IMAGE_PREFIX=
UCLOUD_US3_SIGNED_URL_EXPIRES=3600
UCLOUD_US3_TIMEOUT_SECONDS=60
UCLOUD_US3_SYNC_WORKERS=4
```

`UCLOUD_US3_IMAGE_PREFIX` 默认留空，因此品牌目录直接位于 Bucket 根目录。

## 手工执行

在 `backend` 目录运行预检，预检不会上传文件：

```powershell
uv run python -m scripts.sync_product_images_us3 --dry-run
```

执行完整增量同步：

```powershell
uv run python -m scripts.sync_product_images_us3
```

只同步某个品牌：

```powershell
uv run python -m scripts.sync_product_images_us3 --brand cbanner_womens
```

忽略本地同步清单并重新上传：

```powershell
uv run python -m scripts.sync_product_images_us3 --force
```

排查连接时可限制本次上传数量：

```powershell
uv run python -m scripts.sync_product_images_us3 --limit 1
```

## 定时任务

商品档案现由网页维护。`HedeImportProductsDaily` 保留现有触发时间和重试窗口，直接基于现有档案依次更新图片、补生成提示词和同步标签，不再同步外部商品档案、等待管家婆数据或导入物价。当天已成功的步骤不重复执行，独立物价任务 `HedeImportPriceDaily` 保持停用。

图片步骤通过 `scripts.refresh_product_images --daily` 依次执行：

1. 检查每日图片更新范围内未删除的商品档案。图片路径为空或原文件找不到时，按原始货号、当前货号的顺序寻找原图并关联。原图仍存在的档案保留现有路径。共享位置暂时无法访问时单独计数，下一次运行再检查。
2. 将商品档案引用的新图片或已变化图片增量同步到 US3。
3. 将结果写入 `backend/logs/refresh_product_images.log` 和定时任务运行记录，按品牌记录失效关联、修复、仍待修复、无法核验和复制失败的数量。找不到替代图片时保留原路径。

千百度男女鞋及赫锦共用主图片目录。主目录找不到对应货号时，再查同级的「千百度男女鞋45图准确版」和「千百度45度图」。找到后复制到主目录并关联，保留备用目录中的原图及主目录中已存在的文件。定时任务使用的账号需要有向主图片目录新增文件的权限，复制失败会计入日志。

每日图片业务状态为 `refresh_product_images_daily`。共享目录可访问、路径刷新完成且US3上传无失败时标记成功，不再检查档案导入成功状态；未配置US3、刷新失败、上传失败或执行跨日均不放行后续提示词生成。单个商品没有图片仍按原规则计入缺图，不冒充上传失败。

原 Windows 独立任务 `HedeRefreshProductImages` 已删除，不再保留夜间图片补偿。自动图片更新只由 `HedeImportProductsDaily` 主流程基于网页档案执行，并使用数据库会话锁防止每日图片步骤重复运行。主流程图片子步骤仍沿用 `HedeRefreshProductImages` 作为运行日志名称，这不代表存在同名独立定时任务。原 `backend/scripts/refresh_product_images_daily.cmd` 仅保留为手动运维入口，没有自动触发计划。

手动执行 `scripts.refresh_product_images`（不带 `--daily`）仍支持 `--brand`、`--overwrite`、`--skip-us3`、`--force-us3` 和 `--dry-run-us3`，不读取或写入每日成功状态，也不会因当天自动任务成功而被跳过；这些参数不可与 `--daily` 组合。

## 增量清单

同步状态保存在本机：

```text
backend/.us3_image_sync_manifest.json
```

清单记录对象键、本地文件大小和最后修改时间。它已加入 `.gitignore`。系统不会根据清单自动删除 US3 文件；远端删除必须单独确认，避免误删仍在使用的图片。

## 当前验证

- 预检识别到 27,170 条去重图片引用。
- 其中 27,108 张本地文件可以同步。
- 62 条数据库图片路径当前找不到对应本地文件，会继续使用现有缺图状态。
- 已完成 1 张真实上传及私有签名读取测试，US3 返回 `200 image/jpeg`。
