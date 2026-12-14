-- 由数据库维护者执行。应用仅查本次建档核验需要的列，不写中台商品档案。
GRANT SELECT (
    id, sku, original_sku, color_code, factory_sku, product_name, supplier_name,
    upper_material, lining_material, outsole_material, insole_material, cost_price,
    deleted_at, created_at, updated_at, last_imported_at
) ON public.cbanner_womens_products TO jinbankuai_app;
GRANT SELECT (id, brand, source_table, source_product_id, sku, original_sku, is_active)
ON public.product_archive_identities TO jinbankuai_app;
