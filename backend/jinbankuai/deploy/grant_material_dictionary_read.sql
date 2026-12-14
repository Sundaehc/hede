-- 由商品中台数据库维护者在 commodity_department 执行。仅授权资料收集校验所需的列。
GRANT SELECT (id, brand_scope, attribute_type, attribute_name)
ON public.product_auxiliary_attributes TO jinbankuai_app;
