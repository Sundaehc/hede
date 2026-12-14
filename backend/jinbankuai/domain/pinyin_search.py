"""中文名称的全拼和首字母检索，多音字保留候选读音。"""

from functools import lru_cache

from pypinyin import Style, pinyin


def _ascii_tokens(value: str) -> list[str]:
    return [char.lower() for char in value if char.isascii() and char.isalnum()]


@lru_cache(maxsize=4096)
def _phonetics(name: str, include_ascii: bool) -> tuple[tuple[tuple[str, ...], ...], ...]:
    # 逐字转换，避免姓名碰巧与常见词同字时漏掉姓氏读音。
    syllables = tuple(
        tuple(options) for options in pinyin(
            list(name), style=Style.NORMAL, heteronym=True,
            errors=_ascii_tokens if include_ascii else "ignore",
        )
    )
    initials = tuple(tuple(dict.fromkeys(option[0] for option in options)) for options in syllables)
    return syllables, initials


def _contains(positions: tuple[tuple[str, ...], ...], query: str) -> bool:
    # 只保留已匹配到上一字末尾的查询前缀，不展开多音字的所有组合。
    prefixes: set[int] = set()
    for options in positions:
        next_prefixes: set[int] = set()
        for token in options:
            if query in token:
                return True
            for matched in prefixes:
                rest = query[matched:]
                if token.startswith(rest):
                    return True
                if rest.startswith(token):
                    next_prefixes.add(matched + len(token))
            for length in range(1, min(len(token), len(query) - 1) + 1):
                if token.endswith(query[:length]):
                    next_prefixes.add(length)
        prefixes = next_prefixes
    return False


def matches_pinyin(name: str, query: str, *, include_ascii: bool = False) -> bool:
    return any(_contains(positions, query) for positions in _phonetics(name, include_ascii))
