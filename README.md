# Morr Mail · NAS Mail

在一个工作台里处理邮件、日程、跟进和附件。**Morr Mail** 在 Windows 和 Android 上独立运行；**NAS Mail** 可通过 Web、Docker 或飞牛 fnOS 自托管。两款客户端都不依赖 NAS，未配置大模型也能收发邮件、检索和管理任务。

**[Windows 下载](https://github.com/smudkey/Morr-Mail/releases/download/v1.0.0/Morr-Mail-Windows-x64.zip) · [Android APK](https://github.com/smudkey/Morr-Mail/releases/download/v1.0.0/Morr-Mail-Android.apk) · [飞牛签名包](https://github.com/smudkey/Morr-Mail/releases/download/v1.0.0/NAS-Mail-fnOS-1.0.0.fpk) · [正式版 v1.0.0](https://github.com/smudkey/Morr-Mail/releases/tag/v1.0.0)** · [界面截图](#界面截图) · [功能与更新汇总](#功能与更新汇总) · [快速启动](#快速启动) · [MIT 许可](LICENSE)

[![Morr Mail 工作台首页：下一场会议、日程冲突、任务进度和待处理事项](docs/screenshots/workspace.png)](docs/screenshots/workspace.png)

## 选择运行方式

| 平台 | 获取方式 | 运行说明 |
| --- | --- | --- |
| Windows x64 | [下载独立版](https://github.com/smudkey/Morr-Mail/releases/download/v1.0.0/Morr-Mail-Windows-x64.zip) | 解压整个目录，运行 `Morr Mail.exe`。需要 WebView2 Runtime，无需安装 Python。 |
| Android | [下载 Android APK](https://github.com/smudkey/Morr-Mail/releases/download/v1.0.0/Morr-Mail-Android.apk) | Android 7.0 及以上，支持 arm64-v8a 和 x86_64。[安装与构建](docs/Morr-Mail.md#android) · [源码工程](https://github.com/smudkey/Morr-Mail/releases/download/v1.0.0/Morr-Mail-Android-source.zip) |
| Web | [下载 Web 运行包](https://github.com/smudkey/Morr-Mail/releases/download/v1.0.0/NAS-Mail-Web.zip) | 内含已构建前端与 Python 服务。Windows 可运行 `start.cmd`。 |
| 飞牛 fnOS | [下载已签名 FPK](https://github.com/smudkey/Morr-Mail/releases/download/v1.0.0/NAS-Mail-fnOS-1.0.0.fpk) | 启用 Docker，在应用中心选择「手动安装」。首次安装需要联网。[安装与升级](docs/飞牛安装与升级.md) |
| Docker | [完整源码](https://github.com/smudkey/Morr-Mail/archive/refs/tags/v1.0.0.zip) | [Docker 部署](#nas-部署) |

[飞牛 FPK 校验值](https://github.com/smudkey/Morr-Mail/releases/download/v1.0.0/NAS-Mail-fnOS-1.0.0.fpk.sha256) · [其他下载文件校验值](https://github.com/smudkey/Morr-Mail/releases/download/v1.0.0/SHA256SUMS.txt) · [邮箱与模型接入](docs/Morr-Mail.md) · [工作日演示](docs/工作日演示与测试.md)

## 界面截图

以下为程序运行截图，使用虚构的编辑部工作日数据。点击任一图片可查看大图。

### 读信和回复

| 查看原信与图片附件 | 展开会话，核对历次报价 | 回复邮件，保留草稿 |
| :---: | :---: | :---: |
| [![原信阅读](docs/screenshots/read.png)](docs/screenshots/read.png) | [![同一会话中的三封邮件](docs/screenshots/thread.png)](docs/screenshots/thread.png) | [![撰写拍摄安排回复](docs/screenshots/compose.png)](docs/screenshots/compose.png) |

### 查找和整理

| 搜索主题、正文与附件 | 多选邮件，批量整理 |
| :---: | :---: |
| [![春季刊搜索结果](docs/screenshots/search.png)](docs/screenshots/search.png) | [![批量选择邮件](docs/screenshots/batch.png)](docs/screenshots/batch.png) |

### 从邮件到日程与任务

| 双栏收件箱与邮件预览 | 工作周与冲突日程 |
| :---: | :---: |
| [![双栏收件箱：左侧浏览来信，右侧查看拍摄安排、附件和回复入口](docs/screenshots/inbox.png)](docs/screenshots/inbox.png) | [![工作周日历](docs/screenshots/calendar.png)](docs/screenshots/calendar.png) |
| **跟进事项与等待回复** | **资料库与附件检索** |
| [![跟进列表](docs/screenshots/follow.png)](docs/screenshots/follow.png) | [![资料库](docs/screenshots/library.png)](docs/screenshots/library.png) |

### 手机布局

| 工作台 | 收件箱 | 邮件详情 |
| :---: | :---: | :---: |
| [![手机工作台](docs/screenshots/mobile-home.png)](docs/screenshots/mobile-home.png) | [![手机收件箱](docs/screenshots/mobile-inbox.png)](docs/screenshots/mobile-inbox.png) | [![手机阅读邮件](docs/screenshots/mobile-read.png)](docs/screenshots/mobile-read.png) |

<details>
<summary>查看企业邮箱接入和大模型设置</summary>

| 选择企业邮箱服务 | 统一管理本地和云端模型 |
| :---: | :---: |
| [![邮箱设置](docs/screenshots/account.png)](docs/screenshots/account.png) | [![模型设置](docs/screenshots/models.png)](docs/screenshots/models.png) |

</details>

## 功能与更新汇总

| 功能 | 可以做什么 |
| --- | --- |
| 邮箱与身份 | 输入地址匹配常用服务商，支持 IMAP / SMTP、SSL/TLS、STARTTLS、Microsoft 365、Outlook 及可选的 Google 授权。管理发件身份、签名、目录映射和连接状态。 |
| 工作台 | 查看当天或本周的会议、任务进度和待回复事项。邮件转成跟进后不再重复进入待处理邮件；关联资料只显示当前会话。 |
| 阅读与搜索 | 按发件人、主题、标签归组，组合筛选时间、未读和附件。支持会话阅读、历史记录、批量处理、撤销及后台作业。 |
| 写信与发送 | 使用收件人群组、模板、多草稿和附件引用。发前核对新回复、金额与时间变化，支持定时发送、撤销窗口、失败复核和寄后跟进。 |
| 任务与提醒 | 从原信创建跟进，记录承诺，追踪多人回复。支持稍后处理、唤醒、提醒时段，以及同时完成邮件和关联任务。 |
| 日程与会议 | 双击日历添加日程，查看工作周、月历和议程。重叠会议并排展示；可查找空闲时间、回应邀请、处理改期、准备会前资料与会后纪要。 |
| 附件与资料库 | 预览图片、PDF 和 Office 文档，检索已有文字、比较版本、组织专题资料集、固定离线附件。不进行图片 OCR。 |
| 个人信息整理 | 从邮件整理行程、订单、订阅、账单与报销材料；通过联系人档案、邮件规则和自定义视图减少重复操作。 |
| 可选 AI | 在同一页设置 Ollama、LM Studio 和云端兼容接口。按邮箱及任务授权摘要、翻译、回复、待办提取和简报，查看原文依据、用量与上限。 |
| 性能与离线 | 工作台加载最近 500 封邮件，新信优先、历史邮件分批回填。提供增量刷新、离线草稿、资料包、分块续传和冲突复核。 |
| 存储与迁移 | 支持 EML、MBOX、PST 历史资料处理、跨邮箱复制、导出、备份及恢复演练。退出单个邮箱与清理本机副本分别确认，可按时间清理并保护关联资料。 |

Windows 与 Android 各自保存邮件、草稿、日程和本地状态。两台设备添加同一邮箱时分别向服务商授权。普通整理操作只改变本地副本；关闭程序后，自动收信和定时发送需等程序恢复运行。Microsoft 授权需使用有效的应用注册并符合组织策略。

[功能核对矩阵](docs/功能实施与验证矩阵.md) · [十万封合成邮件性能测试](docs/Morr-Mail.md#大邮箱测试) · [第三方声明](THIRD_PARTY_NOTICES.md)

## 快速启动

使用 Python 3.12 和 Node.js 22。Windows 可双击 `start.cmd` 启动本机 Web 版。也可以在项目根目录激活 Python 虚拟环境后执行：

```sh
python -m pip install -r requirements.txt
npm ci
npm run build
python -m uvicorn server.main:app --host 127.0.0.1 --port 8787 --no-proxy-headers --no-access-log
```

打开 [本机工作台](http://127.0.0.1:8787)。如果下载的是预构建 Web 运行包，安装 Python 依赖后直接执行 `python launch.py`，无需运行 npm。

想先体验截图中的场景，可在构建后运行 `python -m server.demo`，访问 [独立演示环境](http://127.0.0.1:8790)。演示在临时目录中生成 68 封虚构邮件，提供校样回复、会议改期、补发账单和报价变更四个场景。

## NAS 部署

将工程解压到独立目录，不要携带个人运行库。写入 .env（下列命令仅在不存在时新建），反代到 8787，启用 HTTPS，保留原始 Host。配置单个实例，勿同时让两个进程打开同一数据库。数据目录应为本地磁盘。

```sh
python3 -c "import secrets;open('.env','x').write('NAS_TOKEN='+secrets.token_urlsafe(32)+'\n')"
docker compose up -d --build
docker compose ps
```

在自己的 NAS 上查看该文件中的随机配对码并在客户端输入。NAS 默认无示例数据。若演示可在 .env 加 NAS_SAMPLES=1，限首次初始化。数据和密钥保存在 ./data，邮件正文和文件未全盘加密，邮箱授权码和模型密钥通过 device.key 加密。保护整个目录，另存密钥。

### 配置服务商授权（可选）

在 Google Cloud 或 Microsoft Entra 中注册 Web 应用，回调地址精确填写 `NAS_PUBLIC_URL/oauth/callback`（把 NAS_PUBLIC_URL 替换为浏览器可访问的实际地址）。本机默认 `http://127.0.0.1:8787/oauth/callback`，远程部署使用 HTTPS。Google 需要 Gmail 邮箱权限；Microsoft 使用支持相应账号类型的应用和 Exchange Online 委托权限 IMAP.AccessAsUser.All、SMTP.Send、offline_access。服务商的应用审核、组织权限和邮箱协议策略仍可能限制连接。

在 Compose 的 .env 或直接启动服务的进程环境中设置以下变量，仅填写需要的服务商。重启后在设置中核对回调地址。反向代理访问日志应省略授权回调的查询参数。

```dotenv
NAS_PUBLIC_URL=https://mail.example.org
NAS_GOOGLE_CLIENT_ID=
NAS_GOOGLE_CLIENT_SECRET=
NAS_MICROSOFT_CLIENT_ID=
NAS_MICROSOFT_CLIENT_SECRET=
```

## 备份与恢复

在工程根目录用虚拟环境的 python 执行。每次选择新目录。容器内可用 docker compose exec mail python -m server.backup backup /data/backup-001，并把快照另存。快照含个人数据；另外单独保留原始 device.key。

```sh
python -m server.backup backup backups/001
python -m server.backup verify backups/001
python -m server.backup drill backups/001
python -m server.backup restore backups/001 --dest recovered
```

verify 校验摘要、数据库一致性、版本和清单数量；drill 在临时目录使用独立临时密钥演练迁移，检查邮件和文件数量、配对撤销及待发隔离，不校验真实邮箱密钥，也不连接真实邮箱。Compose 可用 NAS_DATA_DIR 指定持久化目录，/health/ready 检查数据库就绪。

恢复不覆盖原库。恢复会检查哈希和数据库，复制当前数据目录下的原始 device.key，清空模型授权、暂停旧发件任务。设置 NAS_DATA 指向 recovered，并设置 NAS_NO_WORKER=1 进行隔离检查。确认邮件、附件、会议信息、已发件后，停止旧进程并在新库启用后台工作。NAS_NO_WORKER 仅停止自动作业，不禁用手动操作。

## 工程结构

| 路径 | 用途 |
| --- | --- |
| src、public | React / TypeScript 前端、演示插图和静态资源 |
| server、tests | FastAPI 邮件引擎、SQLite 存储和自动化测试 |
| windows、tools/windows.py | Windows WebView2 独立客户端和构建脚本 |
| android、ios | Android 本机客户端及 iOS 实验工程 |
| fnos、Dockerfile、compose.yaml | 飞牛模板、容器镜像和部署配置 |
| prototypes、examples | 交互原型和虚构邮件样本 |

## 开发与验证

安装测试依赖后执行：

```sh
python -m pip install pytest
python -m pytest -q tests
```

测试使用临时数据库与模拟服务，不需要真实邮箱或云模型密钥。手机截图来自 Chromium 手机宽度视口；Android 正式签名包已在 Android 15 x86_64 模拟器上安装、启动并验证邮箱设置，iOS 为实验工程。真实邮箱、组织登录策略、设备后台行为及飞牛安装效果取决于实际环境。

## 许可证与数据

项目自有代码使用 [MIT 许可证](LICENSE)。第三方组件见[许可说明](THIRD_PARTY_NOTICES.md)。真实邮件、数据库、备份、密钥文件、服务商配置和个人设备设置应留在本地。
