# 后台访问审计

启用中的超级管理员可以在 **系统管理 → 访问审计日志**（`/access-logs`）只读查看主库 `access_audit_logs`。页面与接口都校验超级管理员角色、账号状态和系统管理权限。普通管理员和仅通过分组或个人授权获得系统管理权限的账号无法查看。原有业务操作日志保持独立，审计列表不提供导出、编辑或删除功能。请限制该表及备份的读取权限，避免将其加入业务报表或只读数据集。

## 查看日志

- 列表按时间从新到旧排列。显示和日期筛选均采用北京时间，选定的开始日、结束日都包含在内。
- 可按账号、姓名、来源 IP、接口路径或已记录的搜索内容查找，并组合筛选事件类型、操作结果。登录失败时的输入账号标为“尝试登录”，不能据此认定本人操作。
- 展开“详情”可查看请求方法、接口、状态码和耗时。如有关联记录，还可查看筛选条件、业务日志编号等。自动加载也会产生数据查看记录。
- 默认每页 50 条，可改为 20 或 100 条。翻页期间固定查询时的最大日志编号。点击“刷新”回到第一页查看新记录。查询审计列表本身会留下访问记录，但不会在审计表中重复记录这次查询的关键词。

## 部署和核对

后端按项目惯例在启动时用 `checkfirst` 建表。版本化迁移为 `20261229_0100`，前置版本为 `20261222_0099`。按现有方式手动重启后端，生产前端重新构建并启动后才会上报页面切换和供应商本地搜索。旧操作不回填。

用测试账号登录，进入商品信息档案，按货号查询，查看一份供应商账本，再退出。用超级管理员账号打开访问审计日志，按测试账号筛选。获授权的数据库管理员也可通过主库核对最近半小时的记录，时间按北京时间显示。

```sql
SELECT created_at AT TIME ZONE 'Asia/Shanghai' AS beijing_time,
       event_type, outcome, username, display_name, client_ip,
       method, route, status_code, duration_ms, details
FROM access_audit_logs
WHERE created_at >= now() - interval '30 minutes'
ORDER BY created_at DESC, id DESC
LIMIT 100;
```

| 事件 | 内容 |
| --- | --- |
| `login`、`logout` | 账号登录与退出。登录失败时，已通过格式校验的输入账号放在 `details.attempted_username`，与认证成功的身份分开。 |
| `feishu_start`、`feishu_login`、`feishu_bind` | 飞书授权发起、回调、绑定。查看 `outcome` 和 `details.result` 判断取消、过期、已登录或成功，不能仅凭 303 判断。 |
| `page_view`、`supplier_search` | 已登录浏览器上报的页面路径及账本切换时确认的品牌、搜索词和供应商 ID。包括缓存页面切换。浏览器上报可能因断网等丢失，仅作为辅助信息。 |
| `view`、`search` | 业务 API 读取与筛选。包含程序自动加载的请求，不等同于用户点击次数。数据查询结果、未提交的本地输入不会记录。 |
| `write`、`export` | 业务变更和导出请求。通过公共写日志方法生成的记录可在 `details.operation_log_ids` 找到对应的 `operation_logs.id`，每次最多 64 条。HTTP 成功不能证明后台任务已经完成。 |

状态包括 `success`、`failed`、`denied`、`rate_limited`、`skipped`。只有身份已经确认的请求才有关联账号。只采集允许的查询字段，单值最多 128 个字符，多选值取前 8 个。过滤常规会话检查、图片、预检、部分轮询。审计表不保存原始 URL、Cookie、认证头、密码字段、飞书授权码、上传内容或响应正文。搜索词可能涉及个人或业务信息，请按公司制度管理留存、归档与清理，本次未启用定时删除。

审计在响应发送后由线程池独立写入。若日志写入失败，后端输出 `Failed to persist private access audit event` 警告，业务响应保持原结果。进程异常退出或数据库不可用期间可能缺记录，需关注告警和表容量。

## 核实公网 IP

登录会话、限流和审计复用同一 IP 解析规则。只允许 `REQUEST_RATE_LIMIT_TRUSTED_PROXY_IPS` 中的直接代理传入来源地址，默认 `127.0.0.1,::1`。对 `X-Forwarded-For` 从右向左跳过已知代理，无该头时才使用 `X-Real-IP`。来源不可确认时可能只得到代理 IP。

公网 Nginx 直接接收用户请求时，在现有赫德站点代理段覆盖这两个请求头。若前方还有 CDN 或负载均衡，先在入口按可信上游校验来源。

```nginx
proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Real-IP $remote_addr;
```

只信任确实受控的代理地址，避免将整个内网设为代理。使用应用层解析时，建议 Uvicorn 使用 `--no-proxy-headers`，防止进入应用前改写直连地址。通用 Web 服务器日志可能另外记录 URL，建议避免在这些日志中保存 OAuth 回调参数。通过手机移动网络和局域网分别做一次登录，核对实际 IP，再确认代理设置。
