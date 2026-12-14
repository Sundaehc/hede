-- 中台数据库维护者在 commodity_department 执行。该视图只供条码预打核验。
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '20s';

CREATE VIEW public.jbk_purchase_summary_edits
WITH (security_barrier = true, security_invoker = false) AS
SELECT l.id, l.action, l.entity_id, 'inventory_record'::text AS entity_type,
       CASE WHEN source.edit_description THEN '编辑单据 ' || p.document_number || '：' ||
            CASE WHEN source.summary_description THEN '修改了 摘要' ELSE '编辑记录' END ELSE '' END AS summary,
       delta.fields AS changed_fields, old_snapshot.fields AS before_data,
       new_snapshot.fields AS after_data, l.created_at
FROM public.operation_logs AS l
JOIN public.inventory_records AS p ON l.entity_id = p.id::text
CROSS JOIN LATERAL (
    SELECT l.changed_fields::jsonb AS changes, lower(replace(btrim(l.action), '-', '_')) AS action,
           starts_with(l.summary, '编辑单据 ' || p.document_number || '：') OR
           starts_with(l.summary, '编辑单据 ' || p.document_number || ':') AS edit_description,
           strpos(l.summary, '摘要') > 0 AS summary_description
) AS source
CROSS JOIN LATERAL (
    SELECT json_object_agg(entry.key, CASE WHEN json_typeof(entry.value) IN ('string', 'null')
                                THEN entry.value ELSE 'false'::json END) AS fields
    FROM json_each(CASE WHEN json_typeof(l.before_data) = 'object' THEN l.before_data ELSE '{}'::json END) AS entry
    WHERE lower(btrim(entry.key)) IN ('summary', '摘要')
) AS old_snapshot
CROSS JOIN LATERAL (
    SELECT json_object_agg(entry.key, CASE WHEN json_typeof(entry.value) IN ('string', 'null')
                                THEN entry.value ELSE 'false'::json END) AS fields
    FROM json_each(CASE WHEN json_typeof(l.after_data) = 'object' THEN l.after_data ELSE '{}'::json END) AS entry
    WHERE lower(btrim(entry.key)) IN ('summary', '摘要')
) AS new_snapshot
CROSS JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('field', 'summary') || coalesce(pair.fields, '{}'::jsonb)
                     ORDER BY entry.ordinal) FILTER (WHERE field.is_summary) AS fields,
           (coalesce(bool_or(field.has_name), false) OR coalesce(
               jsonb_typeof(source.changes) = 'object' AND source.changes <> '{}'::jsonb
               AND NOT (source.changes ?| ARRAY['field', 'field_name', 'key', 'name', 'label']), false
           )) AS has_field_name
    FROM (
        SELECT arr.value, arr.ordinal
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(source.changes) = 'array'
                                  THEN source.changes ELSE '[]'::jsonb END) WITH ORDINALITY AS arr(value, ordinal)
        UNION ALL
        SELECT source.changes, 0
        WHERE jsonb_typeof(source.changes) = 'object' OR
              (jsonb_typeof(source.changes) = 'string' AND lower(btrim(source.changes #>> '{}')) IN ('summary', '摘要'))
        UNION ALL
        SELECT CASE WHEN jsonb_typeof(d.value) = 'object' THEN d.value ELSE '{}'::jsonb END ||
               jsonb_build_object('field', 'summary'), -1
        FROM jsonb_each(CASE WHEN jsonb_typeof(source.changes) = 'object'
                        THEN source.changes ELSE '{}'::jsonb END) AS d
        WHERE lower(btrim(d.key)) IN ('summary', '摘要')
    ) AS entry
    CROSS JOIN LATERAL (
        SELECT coalesce(bool_or(lower(btrim(value #>> '{}')) IN ('summary', '摘要')), false) AS is_summary,
               coalesce(bool_or(nullif(btrim(value #>> '{}'), '') IS NOT NULL), false) AS has_name
        FROM (VALUES (entry.value), (entry.value -> 'field'), (entry.value -> 'field_name'),
                     (entry.value -> 'key'), (entry.value -> 'name'), (entry.value -> 'label')) AS tags(value)
        WHERE jsonb_typeof(value) = 'string'
    ) AS field
    LEFT JOIN LATERAL (
        SELECT jsonb_build_object(
            'old', CASE WHEN jsonb_typeof(entry.value -> k.old_key) IN ('string', 'null')
                   THEN entry.value -> k.old_key ELSE 'false'::jsonb END,
            'new', CASE WHEN jsonb_typeof(entry.value -> k.new_key) IN ('string', 'null')
                   THEN entry.value -> k.new_key ELSE 'false'::jsonb END) AS fields
        FROM (VALUES ('old_value', 'new_value', 1), ('oldValue', 'newValue', 2), ('old', 'new', 3),
                     ('before', 'after', 4), ('from', 'to', 5)) AS k(old_key, new_key, priority)
        WHERE field.is_summary AND jsonb_typeof(entry.value) = 'object'
          AND entry.value ? k.old_key AND entry.value ? k.new_key
        ORDER BY k.priority LIMIT 1
    ) AS pair ON true
) AS delta
WHERE p.document_type = '进货订单' AND p.deleted_at IS NULL
  AND (lower(l.entity_type) IN ('inventory_record', 'inventory_records', 'purchase_order',
                                'purchase_orders', '采购单', '进货订单') OR source.edit_description)
  AND source.action !~ '(^|_)(import|create|insert|add|delete|remove|cancel|export)(_|$)|导入|新增|删除|取消|导出'
  AND (
      delta.fields IS NOT NULL OR (source.edit_description AND source.summary_description)
      OR old_snapshot.fields::jsonb IS DISTINCT FROM new_snapshot.fields::jsonb
      OR CASE
          WHEN source.action IN ('edit', 'update', 'edit_record', 'update_record', '编辑', '修改', '编辑单据', '修改单据')
          -- 编辑日志没列出改了什么，也没有摘要快照；保留空取证记录，防止沿用更早的「已打」。
          THEN old_snapshot.fields IS NULL AND NOT delta.has_field_name
          -- 未识别的动作只保留可能是摘要变更且不能核验的记录，不把它当作完成证据。
          ELSE old_snapshot.fields IS NOT NULL OR (source.edit_description AND NOT delta.has_field_name)
      END
  );

REVOKE ALL ON public.jbk_purchase_summary_edits FROM PUBLIC;
GRANT SELECT ON public.jbk_purchase_summary_edits TO jinbankuai_app;
COMMIT;
