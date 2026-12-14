"""进板块品牌配置。

品牌关键词用于从供应商、仓库名称推断品牌。
新增品牌时在这里加一行，不要在同步脚本里硬编码。

规范 3.2：品牌必须使用配置中的编码和档案表，不得只按早期四个品牌硬编码。
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class Brand:
    code: str
    name: str
    keywords: tuple[str, ...]


BRANDS: tuple[Brand, ...] = (
    Brand("cbanner", "千百度女鞋", ("千百度女鞋", "千百度")),
    Brand("eblan", "伊伴", ("伊伴",)),
    Brand("smiley", "笑脸", ("笑脸",)),
    Brand("yandou", "烟斗", ("烟斗",)),
)


def detect_brand(supplier: str | None, warehouse: str | None) -> str:
    """供应商优先、仓库兜底；都匹配不到返回「其他」。"""
    for source in (supplier or "", warehouse or ""):
        for brand in BRANDS:
            for keyword in brand.keywords:
                if keyword in source:
                    return brand.name
    return "其他"
