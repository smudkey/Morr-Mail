"""Reproducible linear sentence ranker. Trained only on bundled synthetic examples."""

import json
import math
import re
from collections import Counter
from itertools import pairwise
from pathlib import Path

KEY = [
    "请于周五前确认最终报价",
    "明天开会时间改为下午两点",
    "请提供订单和发票",
    "会议地点调整为三楼",
    "需重新提交审核",
    "请确认合同附件",
    "差旅审批已经通过",
    "原预约已取消",
    "项目交付延至下周",
    "请务必先核对收款信息",
    "暂时不要付款",
    "请回复可以参加的时间",
    "需要补齐报销材料",
    "未完成的事项由项目组跟进",
    "预算增加到八万元",
    "合同总额已变更",
    "请明天下午前反馈意见",
    "航班改期请重新确认",
    "您的账单即将到期",
    "已退回付款申请",
    "请及时更新下周排期",
    "附件里是新版图纸",
    "请在截止日期前签署",
    "下周三确认设计方案",
    "行动项由赵经理负责",
    "请尽快核对修改意见",
    "申请已被拒绝",
    "系统维护延期",
    "请注意项目风险",
    "我们决定推迟上线",
    "未收到确认前暂停执行",
    "会议纪要仅供内部查阅",
    "Please confirm the new delivery date",
    "The deadline has changed",
    "Your payment was declined",
    "The meeting is cancelled",
    "Please review the updated document",
    "We need your response by Friday",
]
NOISE = [
    "亲爱的用户您好",
    "早上好",
    "你好",
    "大家好",
    "谢谢您的关注",
    "祝周末愉快",
    "很高兴收到你的来信",
    "感谢各位支持",
    "附件如下",
    "此致敬礼",
    "感谢理解",
    "顺祝商祺",
    "期待下次见面",
    "祝工作顺利",
    "来自我的手机",
    "点击查看全部内容",
    "欢迎您阅读本期新闻",
    "此消息由系统自动发送",
    "请勿直接回复此邮件",
    "如不想继续接收请退订",
    "查看隐私条款",
    "若您不是指定收件人请忽略",
    "请关注我们的公众号",
    "此邮件仅供指定用户",
    "以上信息仅供参考",
    "欢迎订阅",
    "点击此处查看网页版",
    "版权所有",
    "再次感谢您的支持",
    "期待合作",
    "Hello everyone",
    "Best regards",
    "Thank you for your support",
    "Sent from my phone",
    "Dear customer",
    "Unsubscribe from our mailing list",
    "This message was generated automatically",
    "View this email in your browser",
]


def features(text):
    words = re.findall(r"[\u4e00-\u9fff]|[a-z]+", text.lower())
    return Counter([*words, *(x + y for x, y in pairwise(words))])


def train():
    rows = [
        (features(t), label) for label, lines in enumerate([NOISE, KEY]) for t in lines
    ]
    weights = Counter()
    for _ in range(90):
        gradient = Counter()
        for row, label in rows:
            error = label - 1 / (
                1 + math.exp(-sum(weights[t] * n for t, n in row.items()))
            )
            for t, n in row.items():
                gradient[t] += error * n
        for t, g in gradient.items():
            weights[t] += 0.09 * (g - 0.18 * weights[t])
    return {"version": "1.0", "weights": {t: round(x, 5) for t, x in weights.items()}}


if __name__ == "__main__":
    (Path(__file__).resolve().parents[1] / "public" / "ranker.json").write_text(
        json.dumps(train(), ensure_ascii=False, sort_keys=True), encoding="utf-8"
    )
