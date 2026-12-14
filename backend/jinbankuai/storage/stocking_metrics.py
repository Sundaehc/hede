"""Read current metrics for the exact colour-level goods numbers on an application."""

from collections.abc import Iterable

from sqlalchemy import text
from sqlalchemy.orm import Session

_GOODS_METRICS = text("""
    with requested(goods_no) as (
        select unnest(cast(:goods_nos as text[]))
    ), sales_window as (
        select (current_timestamp at time zone 'Asia/Shanghai')::date - 1 as end_date
    ), sales_coverage as (
        -- The first missing source day limits which complete windows we can report.
        select coalesce(min(days.ago), 30) as covered_days
        from sales_window period cross join generate_series(0, 29) as days(ago)
        where not exists (
            select 1 from public.jst_daily_sales where sales_date = period.end_date - days.ago
        )
    )
    select requested.goods_no,
           coalesce(archive.cost_price, quote.unit_cost) as estimated_cost,
           warehouse.quantity + transit.quantity as inventory_quantity,
           warehouse.quantity as warehouse_inventory_quantity,
           transit.quantity as in_transit_inventory_quantity,
           case when available.days >= 3 then coalesce(sales.qty_3d, 0) end as sales_3d,
           case when available.days >= 7 then coalesce(sales.qty_7d, 0) end as sales_7d,
           case when available.days >= 15 then coalesce(sales.qty_15d, 0) end as sales_15d,
           case when available.days >= 30 then coalesce(sales.qty_30d, 0) end as sales_30d
    from requested
    cross join sales_window period
    cross join sales_coverage coverage
    left join public.cbanner_womens_products archive
      on archive.sku = requested.goods_no and archive.deleted_at is null
         and archive.cost_price >= 0 and archive.cost_price <> 'NaN'::numeric
    left join lateral (
        select unit_cost
        from public.jbk_stocking_cost_quotes
        where goods_code = requested.goods_no
        order by source_date_value desc nulls last, updated_at desc nulls last, id desc
        limit 1
    ) quote on true
    cross join lateral (
        select count(*) > 0 as found,
               case when count(stock_qty) = count(*) then sum(stock_qty) end as quantity
        from public.jst_size_stock where product_code = requested.goods_no
    ) warehouse
    cross join lateral (
        select count(*) > 0 as found,
               case when count(purchase_in_transit_qty) = count(*) then sum(purchase_in_transit_qty) end as quantity
        from public.jst_stock_summary where product_code = requested.goods_no
    ) transit
    cross join lateral (
        select count(*) > 0 as found,
               coalesce(min(period.end_date - sales_date) filter (where net_sales_quantity is null), 30) as covered_days,
               sum(net_sales_quantity) filter (where sales_date >= period.end_date - 2) as qty_3d,
               sum(net_sales_quantity) filter (where sales_date >= period.end_date - 6) as qty_7d,
               sum(net_sales_quantity) filter (where sales_date >= period.end_date - 14) as qty_15d,
               sum(net_sales_quantity) as qty_30d
        from public.jst_daily_sales
        where style_code = requested.goods_no and sales_date between period.end_date - 29 and period.end_date
    ) sales
    cross join lateral (
        -- A known JST good can have zero sales on days for which the source has arrived.
        select case when warehouse.found or transit.found or quote.unit_cost is not null or sales.found
                    then least(coverage.covered_days, sales.covered_days) else 0 end as days
    ) available
""")


def read_goods_metrics(db: Session, goods_nos: Iterable[str]) -> dict[str, dict]:
    """Use a single read for all distinct goods and preserve absent metrics as NULL."""
    codes = list(dict.fromkeys(goods_nos))
    if not codes:
        return {}
    rows = db.execute(_GOODS_METRICS, {"goods_nos": codes}).mappings()
    result = {}
    for row in rows:
        metrics = dict(row)
        goods_no = metrics.pop("goods_no")
        result[goods_no] = metrics
    return result
