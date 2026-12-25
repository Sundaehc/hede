# Hede 鞋盒标签 Windows 服务

采购单鞋盒标签由网页生成黑白点阵，服务通过 RAW TSPL 发送到 Windows 打印队列。支持 `80×50 mm`（640×400 点）和 `80×60 mm`（640×480 点）。每次打印请选择与装纸一致的模板。

## 升级到 1.14

1. 在实际点击打印的电脑上，先确认没有正在发送的任务，并核对 Windows 队列和已经出纸的标签。
2. 将 `HedePrintAgentService-1.14.zip` 完整解压到新目录，运行 `Install-Service.cmd`。升级会重启本机打印服务并保留已有配置。
3. 运行 `Check-Service.cmd`，确认服务状态为 `RUNNING`，健康检查结果含 `"version":"1.14"` 和 `"status":"ready"`。若结果中没有版本号，请检查安装位置。

1.14 将整次打印的等待上限延长到 30 分钟，包括等待打印服务空闲和等待各批次完成。网页等待上限为 31 分钟，请同时更新网页和本机打印服务。

1.13 修正了 Windows 同时报告完成和清理作业时误停后续批次的问题。网页或托盘主动取消仍然优先。Windows 若只报告移除、未确认完成，服务会停止后续批次，并提示需要核对的标签序号。请按实际出纸核对货号、尺码和张数后补打，避免重复打印整单。

“取消打印”是操作按钮，出现按钮本身不表示任务已取消。遇到中断时，请保留完整页面提示、发生时间和服务日志。日志可区分网页请求取消、托盘请求取消和 Windows 队列中断，并记录每批提交的张数范围。提交到队列的张数不代表实际出纸张数。

使用笑脸模板前请更新网页，在打印电脑上解压新版安装包并运行 `Install-Service.cmd`。升级会保留已有配置。运行 `Check-Service.cmd`，确认健康检查结果包含 `label_80x50`。在采购单明细的「自定义打印模板」中选「笑脸 80×50」或「笑脸 80×60」，核对尺码和条码后先试印一张。

## 安装电脑

服务必须运行在“实际点击打印，且 Windows 中已经安装 `TSCTTP-244 Pro` 打印队列”的电脑上。打印机通过 USB 连接另一台电脑时，有两种用法：在那台电脑上打开系统并打印；或者先把打印机共享并安装到当前电脑，再在当前电脑运行本服务。浏览器与打印服务必须位于同一台电脑，因为服务只监听 `127.0.0.1`。

1. 在 Windows 的“打印机和扫描仪”中确认打印机名称为 `TSCTTP-244 Pro`，纸张宽 `80 mm`，高 `50 mm` 或 `60 mm`。打印机应安装为所有用户可见的本机打印队列。
2. 解压 `HedePrintAgentService.zip`，双击 `Install-Service.cmd`，在 Windows 权限提示中选择“是”。
3. 安装脚本会把程序安装到 `C:\Program Files\Hede\PrintAgent`，并注册为开机自动启动的 Windows 服务。
4. 双击 `Check-Service.cmd`，应看到服务为 `RUNNING`，接口返回 `"status":"ready"`。
5. 回到采购单明细点击“打印”。任务会直接进入 `TSCTTP-244 Pro` 队列，不再弹出浏览器打印预览。

安装后没有黑色窗口，也不需要用户登录 Windows。服务异常退出时会分别在 5 秒、15 秒和 60 秒后自动重启。

## Windows 托盘

打印服务安装时会添加「Hede Print Tray」启动项。登录 Windows 后，点击任务栏右下角或「^」展开区里的蓝色打印机图标，可以查看本机设备和打印状态。1.5 支持「取消当前中台打印」和「取消最近一次中台打印」。服务先停止后续发送，再尝试撤销对应的 Windows 作业。菜单会保留取消状态，即使 Windows 没有弹出通知也能看到。

Windows 队列只显示已经交给它的批次。取消整次打印请用托盘菜单或采购单明细的「取消打印」。若 Windows 尚未完成撤销，托盘保留重试入口。退出托盘后，可手动运行安装目录中的 `HedePrintTray.exe`，下次登录时也会自动启动。

## 取消本次打印

采购单明细点击“打印”后，旁边显示“取消打印”。1.10 起每批最多向 Windows 队列提交 50 张标签。当前批次离队或报告完成后即提交下一批，取消固定批次间隔。队列尚未完成时，每 0.2 秒检查一次状态。

1.11 移除了单次打印张数和打印请求体大小上限。服务仍按每批 50 张向 Windows 队列提交，并在确认当前批次完成后继续发送，取消时停止后续批次。

取消会停止发送剩余批次，并尝试撤销当前批次的 Windows 作业。Windows 尚未确认移除时，网页会提示仍在取消，并保留重试按钮。已经进入打印机缓冲区的标签可能继续输出。要立即停纸，请按打印机机身暂停键，再检查 Windows 队列中本次的任务。

在打印电脑解压新版安装包并运行 `Install-Service.cmd`，安装脚本会保留现有配置并重启服务。使用已支持取消打印的网页时，只需更新本机打印服务即可应用新批量。`Check-Service.cmd` 的健康检查结果应包含 `paced_print`。任务编号在本机进程内保留一小时（最多 512 个），取消先于打印请求到达时仍会阻止同编号后续打印。服务重启后请从 Windows 队列核对已有任务。

## 配置

配置文件位于 `C:\ProgramData\HedePrintAgent\config.json`：

```json
{
  "printer_name": "TSCTTP-244 Pro",
  "port": 18120,
  "gap_mm": 2,
  "direction": 1,
  "invert_bitmap": true,
  "allowed_origins": [
    "https://platform.hedespace.com",
    "http://127.0.0.1:3001",
    "http://localhost:3001"
  ]
}
```

字段说明：

| 字段 | 默认值 | 用途 |
| --- | --- | --- |
| `printer_name` | `TSCTTP-244 Pro` | Windows 打印机名称 |
| `port` | `18120` | 仅监听本机回环地址的端口 |
| `gap_mm` | `2` | 标签间隙，单位 mm |
| `direction` | `1` | TSPL 打印方向，可设为 `0` 或 `1` |
| `invert_bitmap` | `true` | 反转点阵，使 TSCTTP-244 Pro 输出白底黑字 |
| `allowed_origins` | 平台域名及本地开发地址 | 允许调用打印服务的网页来源 |

修改配置后双击 `Restart-Service.cmd` 才会生效。如正式访问域名不是 `https://platform.hedespace.com`，在 `allowed_origins` 中追加实际完整来源。服务始终只监听 `127.0.0.1`，局域网其他电脑不能直接调用。

## 生成独立 EXE

打印电脑没有 Python 时，可在开发电脑执行：

```powershell
cd E:\hede\backend
uv pip install pyinstaller
.\print_agent\build_tsc_print_agent.cmd
```

构建结果为 `backend\dist\HedePrintAgentService.zip`，将整个 ZIP 复制到打印电脑并解压，不要只复制 EXE。

## 日常维护

- `Check-Service.cmd`：显示 Windows 服务和打印机接口状态。
- `Restart-Service.cmd`：修改配置后重新加载服务。
- `Uninstall-Service.cmd`：移除服务和程序，配置与日志默认保留。
- 服务日志：`C:\ProgramData\HedePrintAgent\logs\service.log`，单文件最大 5 MB，保留 5 份历史日志。

## 常见问题

- 提示“本机打印服务未启动”：运行 `Check-Service.cmd`，确认服务为 `RUNNING`。
- 提示找不到打印机：Windows 打印机名称必须与配置中的 `printer_name` 完全一致。
- 标签上下颠倒：把配置中的 `direction` 在 `0` 和 `1` 之间切换，然后运行 `Restart-Service.cmd`。
- 每张标签纵向偏移：按实际标签纸修改 `gap_mm`，并先在打印机驱动中完成纸张校准。
- 如果更换打印机后又出现颜色反转，可把 `invert_bitmap` 改为 `false`，再运行 `Restart-Service.cmd`。
- 服务运行但找不到打印机：确认该打印机不是仅当前登录用户可见的网络映射，必要时将驱动和打印队列安装为本机所有用户可见。
