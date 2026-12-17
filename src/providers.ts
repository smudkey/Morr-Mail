function mailbox(
  label: string,
  domains: string,
  host: string,
  hint: string,
  smtpPort = 465,
  smtp = "smtp." + host,
  imap = "imap." + host,
) {
  return {
    label,
    domains: domains.split(" ").filter(Boolean),
    hint,
    imap,
    smtp,
    imapPort: 993,
    smtpPort,
    imapSecurity: "tls",
    smtpSecurity: smtpPort === 465 ? "tls" : "starttls",
  };
}
const code = "在邮箱网页版开启 IMAP / SMTP 服务，生成客户端授权码。";
export const mailboxes: Record<string, ReturnType<typeof mailbox>> = {
  outlook: mailbox(
    "Outlook / Hotmail / Live",
    "outlook.com outlook.cn hotmail.com live.com msn.com",
    "",
    "",
    587,
    "smtp-mail.outlook.com",
    "outlook.office365.com",
  ),
  microsoft: mailbox(
    "Microsoft 365 工作或学校账户",
    "",
    "office365.com",
    "",
    587,
    "smtp.office365.com",
    "outlook.office365.com",
  ),
  qq: mailbox(
    "QQ 邮箱 / Foxmail",
    "qq.com foxmail.com",
    "qq.com",
    "在 QQ 邮箱「设置 → 账号与安全」开启 IMAP 服务，生成授权码。",
  ),
  netease: mailbox("网易 163", "163.com", "163.com", code),
  mail126: mailbox("网易 126", "126.com", "126.com", code),
  yeah: mailbox("网易 Yeah", "yeah.net", "yeah.net", code),
  vip163: mailbox("网易 VIP", "vip.163.com", "vip.163.com", code),
  gmail: mailbox(
    "Gmail / Google Workspace",
    "gmail.com googlemail.com",
    "gmail.com",
    "开启 Google 两步验证后，使用应用专用密码。组织账户须允许此功能。",
  ),
  icloud: mailbox(
    "iCloud Mail",
    "icloud.com me.com mac.com",
    "mail.me.com",
    "在 Apple 账户中生成 App 专用密码。",
    587,
  ),
  yahoo: mailbox(
    "Yahoo Mail",
    "yahoo.com",
    "mail.yahoo.com",
    "使用 Yahoo 账户生成的应用专用密码。",
  ),
  sina: mailbox("新浪邮箱", "sina.com", "sina.com", code),
  mobile: mailbox("中国移动 139", "139.com", "139.com", code),
  telecom: mailbox("中国电信 189", "189.cn", "189.cn", code),
  wecom: mailbox(
    "腾讯企业邮箱",
    "",
    "exmail.qq.com",
    "请确认管理员允许第三方客户端，使用客户端专用密码。",
  ),
  ali: mailbox(
    "阿里邮箱企业版",
    "",
    "qiye.aliyun.com",
    "请确认管理员允许 IMAP，按企业要求使用客户端专用密码。",
  ),
  netbiz: mailbox("网易企业邮箱", "", "qiye.163.com", code),
  custom: mailbox(
    "自定义 IMAP / SMTP",
    "",
    "",
    "请填写邮箱服务商提供的加密收发服务器。",
    587,
    "",
    "",
  ),
};
export function identify(address: string) {
  const domain = address.trim().toLowerCase().split("@")[1];
  return (
    Object.keys(mailboxes).find((id) =>
      mailboxes[id].domains.includes(domain),
    ) || ""
  );
}

export const services = [
  { name: "Ollama", local: true, url: "http://127.0.0.1:11434/v1", model: "" },
  {
    name: "LM Studio",
    local: true,
    url: "http://127.0.0.1:1234/v1",
    model: "",
  },
  { name: "自定义本地服务", local: true, url: "", model: "" },
  {
    name: "DeepSeek",
    local: false,
    url: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
  },
  {
    name: "通义千问 · 百炼（北京）",
    local: false,
    url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-plus",
  },
  {
    name: "OpenAI",
    local: false,
    url: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
  },
  {
    name: "硅基流动",
    local: false,
    url: "https://api.siliconflow.cn/v1",
    model: "",
  },
  {
    name: "智谱 GLM",
    local: false,
    url: "https://open.bigmodel.cn/api/paas/v4",
    model: "",
  },
  {
    name: "Kimi · Moonshot",
    local: false,
    url: "https://api.moonshot.cn/v1",
    model: "",
  },
  {
    name: "Gemini",
    local: false,
    url: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "",
  },
  { name: "自定义云端服务", local: false, url: "", model: "" },
];
