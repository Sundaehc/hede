"""Remember attachment order without downloading the first or subsequent files."""

import sqlite3
from contextlib import contextmanager

from jinbankuai.storage.feishu_materials_source import FeishuMaterialsError, WorkbookAttachment

_SCHEMA = """
CREATE TABLE IF NOT EXISTS group_scan (
    chat_id TEXT NOT NULL,
    since_ms INTEGER NOT NULL,
    scanned_until INTEGER NOT NULL,
    PRIMARY KEY (chat_id, since_ms)
);
CREATE TABLE IF NOT EXISTS file_post (
    chat_id TEXT NOT NULL,
    since_ms INTEGER NOT NULL,
    message_id TEXT NOT NULL,
    file_key TEXT NOT NULL,
    filename TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    sender_id TEXT,
    sender_id_type TEXT,
    PRIMARY KEY (chat_id, since_ms, message_id)
);
CREATE INDEX IF NOT EXISTS file_post_order
    ON file_post (chat_id, since_ms, filename, created_at_ms, message_id);
"""


@contextmanager
def open_inbox(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    try:
        db.executescript(_SCHEMA)
        yield db
    finally:
        db.close()


def scan_start(db, chat_id, since_ms, rolling_cutoff):
    """Cover a gap in message history before treating any post as first/second."""
    cursor = db.execute(
        "SELECT scanned_until FROM group_scan WHERE chat_id = ? AND since_ms = ?", (chat_id, since_ms),
    ).fetchone()
    return min(rolling_cutoff, cursor[0] if cursor else since_ms // 1000)


def _pair(posts):
    if len(posts) < 2:
        return None
    first, second = posts[:2]
    if (first.created_at_ms >= second.created_at_ms
            or (len(posts) > 2 and posts[2].created_at_ms == second.created_at_ms)
            or first.file_key == second.file_key
            or not first.sender_id or not second.sender_id
            or first.sender_id_type != second.sender_id_type
            or first.sender_id == second.sender_id):
        return None
    return first, second


def record_posts(db, chat_id, since_ms, attachments, *, scanned_until, eligible_since_ms):
    """Return only a visible second post per exact filename, with its first post for provenance."""
    scope = (chat_id, since_ms)
    current = {item.message_id: item for item in attachments
               if item.chat_id == chat_id and item.created_at_ms >= since_ms}
    names = {item.filename for item in current.values() if item.created_at_ms >= eligible_since_ms}
    pairs = []
    with db:
        for post in current.values():
            key = (*scope, post.message_id)
            values = (post.file_key, post.filename, post.created_at_ms, post.sender_id, post.sender_id_type)
            db.execute(
                "INSERT INTO file_post VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                (*key, *values),
            )
            known = db.execute(
                "SELECT file_key, filename, created_at_ms, sender_id, sender_id_type"
                " FROM file_post WHERE chat_id = ? AND since_ms = ? AND message_id = ?", key,
            ).fetchone()
            if known[:3] != values[:3] or (known[3] and values[3] and known[3:] != values[3:]):
                raise FeishuMaterialsError("飞书消息的历史附件信息不一致，未取件")
            if not known[3] and values[3]:
                db.execute(
                    "UPDATE file_post SET sender_id = ?, sender_id_type = ?"
                    " WHERE chat_id = ? AND since_ms = ? AND message_id = ?", (*values[3:], *key),
                )
        for filename in names:
            rows = db.execute(
                "SELECT message_id, file_key, filename, created_at_ms, sender_id, sender_id_type"
                " FROM file_post WHERE chat_id = ? AND since_ms = ? AND filename = ?"
                " ORDER BY created_at_ms, message_id LIMIT 3", (*scope, filename),
            )
            pair = _pair([WorkbookAttachment(chat_id, *row) for row in rows])
            if pair:
                _, second = pair
                if second.created_at_ms >= eligible_since_ms and second.message_id in current:
                    pairs.append(pair)
        db.execute(
            "INSERT INTO group_scan VALUES (?, ?, ?) ON CONFLICT (chat_id, since_ms)"
            " DO UPDATE SET scanned_until = max(group_scan.scanned_until, excluded.scanned_until)",
            (*scope, scanned_until),
        )
    return sorted(pairs, key=lambda pair: (pair[1].created_at_ms, pair[1].message_id))
