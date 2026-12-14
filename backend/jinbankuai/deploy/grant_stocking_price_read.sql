-- 中台数据库维护者在 commodity_department 执行。仅公开聚水潭含包装的工厂报价。
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '20s';

CREATE OR REPLACE VIEW public.jbk_stocking_cost_quotes
WITH (security_barrier = true) AS
SELECT goods_code, preset_price AS unit_cost, source_date_value, updated_at, id
FROM public.jst_product_price
WHERE preset_price_name = '供应商出厂含包价'
  AND preset_price >= 0 AND preset_price <> 'NaN'::numeric;

REVOKE ALL ON public.jbk_stocking_cost_quotes FROM PUBLIC;
GRANT SELECT ON public.jbk_stocking_cost_quotes TO jinbankuai_app;
COMMIT;
