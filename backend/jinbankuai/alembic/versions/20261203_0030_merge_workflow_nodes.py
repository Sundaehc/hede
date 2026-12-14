"""Merge workflow positions without rewriting the audit trail or inventing approvals."""
import os
import re

from alembic import op
import sqlalchemy as sa

revision = "20261203_0030"
down_revision = "20261203_0029"
branch_labels = None
depends_on = None
SCHEMA = os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade():
    if not re.fullmatch(r"[a-zA-Z_][a-zA-Z_0-9]*", SCHEMA):
        raise ValueError("Invalid workflow schema")
    schema = f'"{SCHEMA}"'
    bind = op.get_bind()
    workflow_node = f"{schema}.jbk_workflow_node"
    style = f"{schema}.jbk_style"
    tasks = f"{schema}.jbk_task"
    days = f"{schema}.jbk_node_days"
    owners = f"{schema}.jbk_step_owner"
    open_states = "'待接收', '处理中', '待处理', '待启动', '未通过'"
    task_key = "'sys:v2:' || left(encode(sha256(convert_to(s.id::text || ':' || cast(:new as text) || chr(58) || 'None', 'UTF8')), 'hex'), 48)"

    for code, old, new, retired in (
        ("03B", "审版结论", "下单审批", None),
        ("07A", "试穿", "试穿/签署确认样", "签署确认样"),
        ("11", "出货", "出货/质检", "质检"),
    ):
        params = {"code": code, "old": old, "new": new, "retired": retired}
        existing = bind.scalar(sa.text(f"select node_name from {days} where node_no=:code"), params)
        if existing not in (old, new):
            raise RuntimeError(f"须核对节点 {code} 的现有配置后再迁移")
        # Historical task rows still use their original names (including non-v2 records).
        bind.execute(sa.text(f"""
            insert into {days} (node_no, node_name, days, hours, is_critical, remark)
            select node_no || 'L', node_name, days, hours, is_critical, remark from {days}
            where node_no=:code and node_name=:old on conflict (node_no) do nothing
        """), params)
        bind.execute(sa.text(f"update {days} set node_name=cast(:new as text) where node_no=:code"), params)
        bind.execute(sa.text(f"""
            insert into {owners} (scope, style_no, step_code, node, open_id, person_name, updated_by, updated_at)
            select scope, style_no, step_code, cast(:new as text), open_id, person_name, updated_by, updated_at
            from {owners} where node in (:old, :retired) and step_code is null
            order by updated_at desc, id desc on conflict do nothing
        """), params)
        if retired is None:
            bind.execute(sa.text(f"""
                update {workflow_node} w set node=cast(:new as text) from {style} s
                where w.style_id=s.id and s.workflow_version=2 and w.node=:old
            """), params)
            bind.execute(sa.text(f"""
                update {tasks} t set node=cast(:new as text), source_task_id={task_key} from {style} s
                where t.style_no=s.style_no and s.workflow_version=2 and t.node=:old
                  and t.source_task_id like 'sys:v2:%' and t.step is null
            """), params)
        else:
            first_action, second_action = (("fitting_result", "sample_confirmed") if code == "07A"
                                           else ("shipment_confirmed", "quality_confirmed"))
            bind.execute(sa.text(f"""
                insert into {workflow_node}
                  (style_id, node, status, revision, entered_at, clock_started_at, completed_at, actor, data)
                select n.style_id, cast(:new as text),
                       case when count(*)=2 and bool_and(n.status='passed') then 'passed' else 'active' end,
                       max(n.revision)+1, min(n.entered_at),
                       min(n.clock_started_at) filter (where n.node=:old or :code<>'11'),
                       case when count(n.completed_at)=2 and bool_and(n.status='passed') then max(n.completed_at) end,
                       case when count(*)=2 and bool_and(n.status='passed')
                            then (array_agg(n.actor order by n.completed_at desc nulls last, n.id desc))[1] end,
                       coalesce((jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                           'goods_arrived_at', n.data->'goods_arrived_at', 'arrival_evidence', n.data->'arrival_evidence'
                       ))) filter (where n.node=:old and :code='11'))->0, '{{}}'::jsonb) ||
                       jsonb_build_object('actions', jsonb_object_agg(
                           case when n.node=:old then cast(:first_action as text) else cast(:second_action as text) end,
                           jsonb_build_object('status', n.status,
                               'completed_at', to_char(n.completed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                               'actor', n.actor, 'data', n.data)
                       ))
                from {workflow_node} n join {style} s on s.id=n.style_id
                where s.workflow_version=2 and n.node in (:old, :retired)
                group by n.style_id
            """), {**params, "first_action": first_action, "second_action": second_action})
            # Keep one unfinished task ID when there was one. Old completed tasks/events remain as evidence.
            bind.execute(sa.text(f"""
                with picked as (
                    select distinct on (s.id) t.id task_id, s.id
                    from {tasks} t join {style} s on s.style_no=t.style_no
                    join {workflow_node} w on w.style_id=s.id and w.node=cast(:new as text) and w.status='active'
                    where s.workflow_version=2 and coalesce(s.flow_status, '') not in ('已完成','已取消')
                      and t.node in (:old, :retired) and t.step is null and t.source_task_id like 'sys:v2:%'
                      and t.status in ({open_states})
                    order by s.id, (t.node=:old) desc, t.id
                )
                update {tasks} t set node=cast(:new as text), source_task_id={task_key},
                    status=case when t.status='未通过' then '处理中' else t.status end
                from picked s where t.id=s.task_id
            """), params)
            bind.execute(sa.text(f"""
                update {tasks} t set status='已取消' from {style} s
                where t.style_no=s.style_no and s.workflow_version=2 and t.node in (:old, :retired)
                  and t.step is null and t.source_task_id like 'sys:v2:%' and t.status in ({open_states})
            """), params)
        finished_filter = "('已取消')" if retired is None else "('已完成', '已取消')"
        bind.execute(sa.text(f"""
            insert into {tasks} (source_task_id, style_no, node, status, created_at_task, owners)
            select {task_key}, s.style_no, cast(:new as text), '待接收', w.entered_at, '[]'::json
            from {style} s join {workflow_node} w on w.style_id=s.id and w.node=cast(:new as text)
            where s.workflow_version=2 and w.status in ('active', 'rejected')
              and coalesce(s.flow_status, '') not in {finished_filter}
            on conflict (source_task_id) do nothing
        """), params)
        bind.execute(sa.text(f"""
            update {style} set current_node=cast(:new as text) where workflow_version=2 and current_node in (:old, :retired)
        """), params)


def downgrade():
    raise RuntimeError("合并节点的业务事实无法自动拆回；保留原始事件并由管理员审计回退")
