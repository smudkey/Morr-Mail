"""Build account-local conversations from RFC message references, including out of order replies."""

import hashlib
import re
from email import policy
from email.parser import BytesHeaderParser
from email.utils import getaddresses

from .store import decode, get, uid


def headers(message):
    def emails(field):
        return list(
            dict.fromkeys(
                a for _, a in getaddresses([str(message.get(field, ""))]) if "@" in a
            )
        )

    refs = re.findall(
        r"<[^<>\s]+>",
        str(message.get("References", "")) + " " + str(message.get("In-Reply-To", "")),
    )
    return {
        "toList": emails("To"),
        "ccList": emails("Cc"),
        "replyTo": emails("Reply-To"),
        "refs": list(dict.fromkeys(refs))[-50:],
    }


def link(c, m, parent=None):
    account = m["account"]
    keys = {m.get("messageId"), *m.get("refs", [])}
    keys.discard(None)
    keys.discard("")
    groups = set()
    for key in keys:
        row = c.execute(
            "select group_id from message_keys where account=? and ref=?",
            (account, key),
        ).fetchone()
        if row:
            groups.add(row[0])
    if parent:
        row = c.execute(
            "select group_id from conversation where account=? and mid=?",
            (account, parent),
        ).fetchone()
        if row:
            groups.add(row[0])
    group = min(groups) if groups else uid()
    for other in groups - {group}:
        for table in ("message_keys", "conversation"):
            c.execute(
                f"update {table} set group_id=? where group_id=? and account=?",
                (group, other, account),
            )
    c.executemany(
        "insert or ignore into message_keys values(?,?,?)",
        ((account, key, group) for key in keys),
    )
    c.execute(
        "insert or ignore into conversation(account,mid,group_id) values(?,?,?)",
        (account, m["id"], group),
    )
    index_hints(c, m)


# Candidates are review hints, never conversation membership or automatic actions.
PREFIX = re.compile(
    r"^(?:(?:re|fw|fwd|回复|转发|答复|更新|更正|修订|改期|变更|调价)\s*[:：]\s*)+",
    re.IGNORECASE,
)
SUFFIX = re.compile(
    r"[\s（(【\[：:·\-]*(?:最新|更新|调整|更正|改期|调价|变更|修订|新版|涨价|降价|v\d+)(?:版|通知)?[）)】\]]*$",
    re.IGNORECASE,
)
REFERENCE = re.compile(
    r"(合同|项目|报价|订单|预约|预订|工单|询价|采购)(?:编号|号|编码|ID)\s*[:：#]?\s*([a-z0-9][a-z0-9_-]{2,49})(?![a-z0-9_-])",
    re.IGNORECASE,
)


def index_hints(c, m):
    mid = m["id"]
    subject = m.get("subject", "")[:1000].strip()
    topic = re.sub(r"\s+", "", SUFFIX.sub("", PREFIX.sub("", subject))).casefold()
    ids = {
        x[1] + ":" + x[2].casefold()
        for x in REFERENCE.finditer(
            subject + "\n" + m.get("body", "")[:8000].split("\n>")[0]
        )
    }
    terms = [("ref", ref) for ref in sorted(ids)[:8]]
    if len(topic) >= 2 and topic not in (
        "无主题",
        "通知",
        "提醒",
        "账单",
        "自动回复",
        "newsletter",
        "nosubject",
    ):
        terms.append(("topic", topic))
    peers = (
        [m.get("address", ""), *m.get("replyTo", [])]
        if m.get("box") != "sent"
        else m.get("toList", []) + m.get("ccList", [])
    )
    keys = set()
    if not m.get("automatic") and not m.get("mailingList"):
        for peer in list(dict.fromkeys(peers))[:32]:
            if "@" not in peer:
                continue
            for kind, term in terms:
                tag = hashlib.sha256(
                    "\0".join([m["account"], peer.casefold(), kind, term]).encode()
                ).hexdigest()
                keys.add((mid, tag, kind))
    c.executemany(
        "insert or ignore into review_keys values(?,?,?)", keys or [(mid, "", "")]
    )


def candidates(c, id, source, group):
    if not group:
        return []
    # Start with this message's lookup keys, even before SQLite has statistics.
    matches = c.execute(
        """
    select r.*, t.seq, min(b.kind) as reason
    from review_keys a cross join review_keys b on a.tag=b.tag and b.tag<>''
    cross join conversation t on t.mid=b.mid cross join records r on r.id=t.mid
    where a.mid=? and a.tag<>'' and t.account=? and t.group_id<>?
    and r.kind='mail' and not r.deleted
    and json_extract(r.doc,'$.box') in ('inbox','archive','sent')
    group by t.seq order by t.seq desc limit 51""",
        (id, source["account"], group[0]),
    )
    rows = []
    for row in matches:
        m = decode(row)
        rows.append(
            {
                "id": m["id"],
                "seq": row["seq"],
                "date": m["date"],
                "sender": m["sender"],
                "subject": m["subject"],
                "body": m["body"][:1600],
                "sent": m["box"] == "sent",
                "reason": "相同业务编号" if row["reason"] == "ref" else "相近主题",
            }
        )
    return rows


def migrate(c):
    c.executescript("""
    create table if not exists review_keys(mid text,tag text,kind text,primary key(mid,tag));
    create index if not exists review_hints on review_keys(tag) where tag<>'';
    create table if not exists conversation(seq integer primary key autoincrement, account text, mid text unique, group_id text);
    create index if not exists by_conversation on conversation(account,group_id);
    create table if not exists message_keys(account text,ref text,group_id text,primary key(account,ref));
    create index if not exists by_group on message_keys(account,group_id);
    create index if not exists by_raw on records(json_extract(doc,'$.account'),json_extract(doc,'$.raw')) where kind='mail';
    create index if not exists by_received on records(json_extract(doc,'$.date') desc,id) where kind='mail' and not deleted;
    """)
    for row in c.execute("""select * from records where kind='mail' and not deleted
        and not exists(select 1 from conversation where mid=records.id) order by updated"""):
        m = decode(row)
        content = c.execute(
            "select content from blobs where hash=?", (m["raw"],)
        ).fetchone()
        if content:
            import json

            fields = headers(
                BytesHeaderParser(policy=policy.default).parsebytes(content[0])
            )
            m.update(fields)
            c.execute(
                "update records set doc=json_patch(doc,?) where id=?",
                (json.dumps(fields), m["id"]),
            )
        link(c, m)
    for row in c.execute(
        """select r.* from records r where r.kind='mail' and not r.deleted and not exists(select 1 from review_keys k where k.mid=r.id)"""
    ):
        index_hints(c, decode(row))


def context(c, id):
    source = get(c, id, "mail")
    group = c.execute("select group_id from conversation where mid=?", (id,)).fetchone()
    result = []
    if group:
        for row in c.execute(
            """select r.*,t.seq from conversation t join records r on t.mid=r.id
                               where t.account=? and t.group_id=? and not r.deleted order by t.seq desc""",
            (source["account"], group[0]),
        ):
            m = decode(row)
            result.append(
                {
                    "id": m["id"],
                    "seq": row["seq"],
                    "sender": m["sender"],
                    "address": m["address"],
                    "date": m["date"],
                    "body": m["body"][:1600],
                    "subject": m["subject"],
                    "sent": m["box"] == "sent",
                }
            )
    latest = max([m["seq"] for m in result] or [0])
    hints = candidates(c, id, source, group)
    version = f"{group[0] if group else id}:{latest}:{len(result)}"
    if hints:
        version += (
            ":"
            + hashlib.sha256(
                ",".join(str(x["seq"]) for x in hints).encode()
            ).hexdigest()
        )
    return {
        "account": source["account"],
        "rev": source["rev"],
        "version": version,
        "related": hints[:50],
        "limited": len(hints) > 50,
        "items": result,
    }


def cursor(c):
    return c.execute("select coalesce(max(seq),0) from conversation").fetchone()[0]
