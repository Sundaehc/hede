"""Editable decision parameters. Sales windows, source checks and stop conditions stay in code."""
from decimal import Decimal

MEN, WOMEN, EBLAN = "cbanner_mens", "cbanner_womens", "eblan"
SMILEY = "smiley"
BRANDS = {SMILEY: "笑脸", MEN: "千百度男鞋", WOMEN: "千百度女鞋", EBLAN: "伊伴"}
W_SIZES = "35 36 37 38 39 40".split()
M_SIZES = "38 39 40 41 42 43 44".split()


def field(key, label, default, unit="双", low=1, high=1000000, *, columns=None, total=None, step=1, order=None):
    return dict(key=key, label=label, default=default, unit=unit, min=low, max=high,
                columns=columns, total=total, step=step, order=order)


def group(section, title, hint, *fields):
    return dict(section=section, title=title, hint=hint, fields=list(fields))


def days(key, label, value, high=365):
    return field(key, label, value, "天", 1, high)


def percent(key, label, value):
    return field(key, label, value, "%", 0, 100)


def template(key, label, values, columns, total=100, unit="%"):
    return field(key, label, values, unit, 0, total, columns=columns, total=total)


def scale(key, label, values, unit, order="asc", high=100):
    return field(key, label, values, unit, 0, high, columns=["5 分", "4 分", "3 分", "2 分"], order=order)


_MEN_BATCHES = {
    300: [22, 40, 61, 61, 61, 35, 20], 240: [18, 31, 49, 49, 49, 28, 16],
    200: [16, 27, 40, 40, 39, 24, 14], 180: [15, 25, 35, 35, 35, 22, 13],
    160: [13, 22, 32, 32, 31, 19, 11], 120: [9, 16, 25, 25, 24, 13, 8],
    100: [7, 14, 21, 21, 20, 11, 6], 80: [6, 10, 17, 17, 17, 8, 5],
    60: [4, 8, 12, 13, 12, 7, 4], 40: [3, 5, 8, 8, 8, 5, 3],
}

GROUPS = {
    SMILEY: [
        group("商品分级", "按净销和现货分级", "爆款优先于动销。低销量商品现货超过切货线归为切货，其余归为滞销。",
              field("hot_sales", "爆款 · 180 天净销 ≥", 500),
              field("active_sales", "动销 · 180 天净销 ≥", 300),
              field("slow_sales", "滞销 · 365 天净销 ≤", 30, low=0),
              field("clear_stock", "切货 · 现货 >", 100, low=0)),
        group("补货条件", "按可售现货触发", "动销看总量或单码，爆款只看总量。切货、滞销及未分级商品不补。",
              field("active_target", "动销 · 现货低于并补至", 150),
              field("low_size", "动销 · 任一码现货 <", 10, low=0),
              field("hot_target", "爆款 · 现货低于并补至", 300)),
        group("配码比例", "35–40 码目标配比", "按目标总量分码后，分别扣除同码现货与采购在途，只补正缺口。",
              template("ratios", "动销和爆款", [10, 21, 26, 21, 14, 8], W_SIZES)),
    ],
    MEN: [
        group("商品分级", "S / A 主推款试评", "原 S、A、B 可试算，原 C–F 或清仓店有销售时停补。试评不会改写档案等级。",
              field("s_sales", "S · 常规周销 ≥", 35), field("s_prev", "S · 上周总销 ≥", 7),
              percent("s_margin", "S · 原毛利率 ≥", 8), field("a_sales", "A · 常规周销 ≥", 7),
              percent("a_margin", "A · 原毛利率 ≥", 5), field("promo_stock", "主推款最低现货", 10)),
        group("商品分级", "低销与反季保护", "月销为零时按历史销量试评 D / E / F。新品、反季、价格和核心码仍需复核。",
              days("protect_days", "首上保护期", 60), field("summer_high", "反季 · 4–9 月销量高线", 30),
              field("summer_low", "反季 · 4–9 月销量低线", 5),
              field("history_d", "D · 历史销量 ≥", 300), field("history_e", "E · 历史销量 ≥", 100),
              field("month_sales", "常规月销分界", 5)),
        group("补货条件", "到货后的最大缺口", "目标期包含交期。缺口低于起订量时暂缓，达到起订量后按箱规向上取整。",
              days("lead", "默认交期", 15, 90), days("s_horizon", "原 S 目标期", 30),
              days("horizon", "其他目标期", 21), field("minimum", "起订量", 40), field("box", "每箱数量", 1),
              days("pause_days", "常规 B 款暂停追单天数", 90)),
        group("配码比例", "38–44 码补单模板", "优先参考同色、同主款近一年发货。样本不足时可在试算中指定模板。",
              field("sample", "最低发货样本", 30),
              template("standard", "标准补单", [14, 21, 30, 30, 30, 21, 14], M_SIZES, 160, "双"),
              template("cotton", "棉鞋补单", [13, 20, 29, 30, 30, 22, 16], M_SIZES, 160, "双")),
        group("配码比例", "240–285 特大码补单模板",
              "默认按 2026 年 1 月 1 日至 12 月 20 日特大码组有效发货折算为 160 双。仅在单款复核时手动指定，首单不套用。",
              template("extended", "特大码补单", [9, 16, 27, 32, 33, 20, 11, 5, 4, 3],
                       [str(n) for n in range(240, 286, 5)], 160, "双")),
        group("配码比例", "温州首单批量表", "每行合计须等于首单批量。棉鞋 100 双单独配置，其他批量使用标准表。",
              *(template(f"first_{n}", f"首单 {n} 双", row, M_SIZES, n, "双") for n, row in _MEN_BATCHES.items()),
              template("first_cotton", "棉鞋 100 双", [7, 12, 20, 20, 21, 13, 7], M_SIZES, 100, "双")),
    ],
    WOMEN: [
        group("商品分级", "近 7 天销量和出单天数", "两项都达标才进入相应等级。上市第 5–6 天连续 5 天出单且达到一般销量线可提前评为一般。",
              field("hot_sales", "好卖 · 周销 ≥", 70), days("hot_days", "好卖 · 出单 ≥", 5, 7),
              field("active_sales", "一般 · 周销 ≥", 10), days("active_days", "一般 · 出单 ≥", 4, 7)),
        group("补货条件", "同款同色周转", "周转不高于触发天数时补至目标，起订量超过上限时暂缓。较差款不追单。",
              field("hot", "好卖", [20, 30, 35], "天", 1, 365, columns=["触发", "目标", "上限"], order="asc"),
              field("active", "一般", [15, 20, 28], "天", 1, 365, columns=["触发", "目标", "上限"], order="asc"),
              field("minimum", "默认起订量", 60, high=300), days("lead", "交期", 15, 90),
              days("stop_days", "剩余正价期停补线 ≤", 15),
              field("trend", "近 3 天日销涨跌预警", 30, "%", 1, 99)),
        group("配码比例", "按同款分码实销分配", "按近 30 天实销预配，单款可指定参考配比。核实正常齐码销售日及采购审核量后才能调整、复制。",
              field("size_min", "最低有效分码销量", 1)),
    ],
    EBLAN: [
        group("商品分级", "四项加权评分", "新款测试期内标记为测试 T。退货率超标或连续两周未达标时，每项降一级。",
              days("test_days", "新品测试期", 14),
              field("return_diff", "退货率高于均值 ≥", 5, "百分点", 1, 100),
              template("weights", "评分权重", [40, 25, 20, 15], ["贡献", "净售罄", "可售天数", "退货率"]),
              field("cutoffs", "等级最低分", [4.3, 3.5, 2.7, 2], "分", 1, 5, step=0.01,
                    columns=["S", "A", "B", "C"], order="desc")),
        group("商品分级", "单项得分界线", "按 5 分至 2 分顺序判断，未达标记 1 分。",
              scale("rank", "销售排名 ≤", [10, 30, 60, 80], "%"),
              scale("sell", "净售罄率 ≥", [70, 55, 40, 25], "%", "desc"),
              scale("days", "可售天数 ≤", [20, 35, 50, 75], "天", high=365),
              scale("returns", "退货率 ≤", [55, 60, 65, 70], "%")),
        group("补货条件", "销售期和可售库存", "C / D 停补。满足净售罄或核心断码要求后，按日均净销乘以交期与安全天数之和，再抵扣现货和在途。",
              days("lead", "交期", 10, 90), days("safety", "安全库存", 5),
              days("stop_days", "剩余销售期停补线 ≤", 15), days("cover", "可售天数须低于", 15),
              field("daily", "14 天日均净销 ≥", 1, step=0.1, low=0.1),
              percent("min_sell", "净售罄率 ≥", 30), percent("core", "或核心齐码率 <", 80),
              field("limit", "含回流库存上限", 110, "%", 1, 300)),
        group("配码比例", "35–40 码首单模板", "补单优先采用分码实销。无实销配比时参考品类模板，优先补齐 36–38 码。",
              template("长靴", "长靴", [12, 23, 29, 21, 10, 5], W_SIZES),
              template("凉鞋", "凉鞋", [9, 19, 28, 23, 13, 8], W_SIZES),
              template("休闲鞋", "休闲鞋", [9, 20, 29, 24, 13, 5], W_SIZES),
              template("女单鞋", "女单鞋", [15, 23, 25, 21, 10, 6], W_SIZES)),
    ],
}
DEFAULTS = {brand: {f["key"]: f["default"] for g in groups for f in g["fields"]} for brand, groups in GROUPS.items()}


def validate(brand, values):
    if brand not in DEFAULTS or not isinstance(values, dict) or values.keys() != DEFAULTS[brand].keys():
        raise ValueError("品牌或规则字段不匹配，请重新加载")
    result = {}
    for group_def in GROUPS[brand]:
        for spec in group_def["fields"]:
            key, label = spec["key"], spec["label"]
            row = values[key] if spec["columns"] else [values[key]]
            if not isinstance(row, list) or len(row) != len(spec["columns"] or [label]):
                raise ValueError(f"{label}的项目数不匹配")
            for n in row:
                if (type(n) not in (int, float) or not spec["min"] <= n <= spec["max"]
                        or Decimal(str(n)) % Decimal(str(spec["step"]))):
                    raise ValueError(f"{label}须在 {spec['min']}–{spec['max']} 之间，步长 {spec['step']}")
            if spec["total"] and sum(row) != spec["total"]:
                raise ValueError(f"{label}合计须为 {spec['total']}{spec['unit']}")
            if spec["order"] and any(a >= b if spec["order"] == "asc" else a <= b for a, b in zip(row, row[1:])):
                raise ValueError(f"{label}须严格{'递增' if spec['order'] == 'asc' else '递减'}")
            normalized = [int(n) for n in row] if spec["step"] == 1 else row
            result[key] = normalized if spec["columns"] else normalized[0]
    v = result
    if brand in (WOMEN, SMILEY) and v["hot_sales"] <= v["active_sales"]:
        raise ValueError("高销量等级的销量线须高于普通等级")
    if brand == SMILEY and (v["active_target"] > v["hot_target"] or v["slow_sales"] >= v["active_sales"]):
        raise ValueError("请核对滞销、动销和爆款的分级及补货目标")
    if brand == WOMEN and v["hot_days"] < v["active_days"]:
        raise ValueError("好卖出单天数不可少于一般")
    if brand == MEN and not (v["lead"] <= v["horizon"] <= v["s_horizon"] and v["s_sales"] >= v["a_sales"]
                             and v["s_margin"] >= v["a_margin"] and v["history_d"] > v["history_e"]
                             and v["summer_high"] > v["summer_low"]):
        raise ValueError("请核对男鞋等级高低线及交期、普通目标期、S 目标期的顺序")
    return result
