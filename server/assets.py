"""An attachment reference belongs to a message, independently of blob deduplication."""

from .store import check, get


def available(c, mail):
    check(
        not get(c, mail["account"], "account").get("disabled"),
        "来源邮箱已停用，请重新授权或选择其他原信",
        403,
    )


def uploaded(c, h):
    return bool(
        c.execute("select 1 from standalone_uploads where hash=?", (h,)).fetchone()
    )


def register(c, f):
    c.execute("insert or ignore into standalone_uploads values(?)", (f["hash"],))
    return f


def require(c, h, mid="", *, raw=False):
    check(isinstance(h, str) and isinstance(mid, str), "请核对附件来源")
    if mid:
        m = get(c, mid, "mail")
        available(c, m)
        check(
            (raw and m.get("raw") == h) or any(x["hash"] == h for x in m["files"]),
            "此文件不属于所选原信",
            404,
        )
        return
    if uploaded(c, h):
        return
    check(
        c.execute("select 1 from blobs where hash=?", (h,)).fetchone(),
        "文件不存在",
        404,
    )
    # Legacy bare downloads are confined to uniquely local EML imports/samples.
    owners = c.execute(
        """select distinct json_extract(r.doc,'$.account') from records r, json_each(r.doc,'$.files') j
        where r.kind='mail' and not r.deleted and json_extract(j.value,'$.hash')=? limit 2""",
        (h,),
    ).fetchall()
    check(
        [x[0] for x in owners] == ["local"], "需要原信引用，请从来源邮件重新打开", 403
    )
