"""Derive coarse writing preferences locally without forwarding examples."""

import re
from collections import Counter
from statistics import median

from fastapi import APIRouter

from .store import check, db, get, save

router = APIRouter()


def derive(samples):
    text = [
        re.split(r"\n(?:> |-- |On .{1,160}wrote:|—— |From: )", m["body"].strip())[
            0
        ].strip()
        for m in samples
    ]
    check(all(text), "样例需包含正文")

    def greeting(s):
        for phrase in (
            "您好",
            "你好",
            "大家好",
            "各位好",
            "尊敬的",
            "亲爱的",
            "Dear",
            "Hi",
            "Hello",
        ):
            if s.lower().startswith(phrase.lower()):
                return phrase
        return "直入主题"

    opening = Counter(greeting(s) for s in text).most_common(1)[0][0]
    length = round(median([len(s) for s in text]))
    formal = sum(
        bool(re.search("您|敬请|谨|烦请|此致|敬礼|Dear|Regards", s, re.IGNORECASE))
        for s in text
    )
    thanks = sum(
        bool(re.search("感谢|谢谢|多谢|Thanks", s[-35:], re.IGNORECASE)) for s in text
    )
    tone = "正式礼貌" if formal * 2 >= len(text) else "自然简洁"
    end = "简短致谢" if thanks * 2 >= len(text) else "直接收尾"
    return f"开头：{opening}；语气：{tone}；常用长度约 {length} 字；结尾：{end}"


@router.put("/accounts/{account}/style")
def style(account: str, d: dict):
    with db(True) as c:
        a = get(c, account, "account")
        check(
            not a.get("disabled") and a["rev"] == d.get("rev"),
            "账号已变更，请刷新",
            409,
        )
        identity = d.get("identity")
        check(identity and identity in (a["address"], a.get("alias")), "未知发件身份")
        ids = d.get("ids")
        check(
            isinstance(ids, list)
            and len(ids) <= 8
            and all(isinstance(s, str) for s in ids)
            and len(set(ids)) == len(ids),
            "请选择最多8封不同的样例",
        )
        styles = a.get("styles", {})
        if ids:
            samples = [get(c, k, "mail") for k in ids]
            check(
                all(
                    m["box"] == "sent"
                    and m["account"] == account
                    and m["address"].casefold() == identity.casefold()
                    for m in samples
                ),
                "只能选择此身份的已发邮件",
                409,
            )
            styles[identity] = {"ids": ids, "profile": derive(samples)}
        else:
            styles.pop(identity, None)
        return save(
            c, "account", dict(a, styles=styles, policyRev=a.get("policyRev", 0) + 1)
        )
