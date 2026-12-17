# Morr Mail · Windows、Android 与 Outlook 接入

Windows 和 Android 各自运行一个邮箱，邮件、日程、草稿、附件和授权保存在各自设备上。两端都不要求部署、填写地址或配对飞牛。两端添加同一个邮箱时，各自向邮箱服务商授权和下载；本地归档、已读、任务、私人备注不会通过飞牛或另一台设备互相同步。首个“本地邮箱”用于体验，不会向外发送。关闭 Windows 窗口或 Android 被系统停止后，收信和定时发送需等程序恢复运行。请勿依赖关机后的定时发送。

## Windows x64

解压整个 Morr-Mail-Windows-x64.zip，双击目录内的 Morr Mail.exe。需要 Microsoft Edge WebView2 Runtime，无需安装 Python 或启动 start.cmd。源码目录也可用 desktop.cmd 打开已编译的独立版。本地服务只监听 127.0.0.1:18787，需保持端口空闲。数据在 %LOCALAPPDATA%\Morr Mail\Mailbox，关闭应用后再备份整个目录，包括 device.key。设备锁保护界面缓存，不等于邮箱原件全盘加密。

从完整工程构建：先准备 Python 3.12 虚拟环境 .venv、requirements.txt、Pillow 和 PyInstaller 6.16.0，运行 npm ci，再运行 npm run windows。首次构建下载并校验 WebView2 SDK。

## Android

下载 [Morr Mail 正式版 APK](https://github.com/smudkey/Morr-Mail/releases/download/v1.0.0/Morr-Mail-Android.apk)，在 Android 7.0 或更新系统中打开安装。应用包名为 `cn.nasmail.personal`。如果以前安装过开发调试包，签名不同会导致无法覆盖安装。请先导出重要草稿、邮件及资料，再决定是否卸载旧包。卸载会清除应用私有数据。

首次打开，点右上角「快捷入口与提醒」→「设置」→「邮箱」。下图为 Android 15 模拟器实际安装界面。

<img src="screenshots/android-setup.png" alt="Morr Mail 安卓版添加邮箱" width="300">

从源码构建需要 JDK 17、Android SDK 35、Python 3.12 和 Node.js 22。首次构建需联网获取 Gradle、Maven 和 Python 依赖。解压源码后在根目录运行 npm ci、npm run android，设置 ANDROID_HOME 或自行创建 android/local.properties，在 android 目录执行：

```powershell
.\gradlew.bat :app:compileDebugJavaWithJavac :app:generateDebugPythonRequirements :app:mergeDebugPythonSources
```

以上命令验证编译；要自行构建 APK，可执行 `./gradlew :app:assembleRelease` 并使用自己的 Android 发布密钥签名。目标 arm64-v8a、x86_64。手机使用应用私有目录和进程内邮件引擎。清除应用数据或卸载会清除本机记录。手机端历史回填默认每个目录每轮 10 封，系统内存使用率达到 85% 时暂停历史回填。新邮件优先，设置 → 邮箱可调整资源限制。

## 快速连接

设置 → 邮箱：输入邮箱地址，常用域名会自动带入收发参数。QQ、网易等需要在邮箱网页端启用 IMAP，再生成授权码。Gmail 在已配置 Google 应用的 NAS 上可选 Google 授权；其他情况下使用 Google 允许的应用专用密码。企业域名可手选 Microsoft 365、腾讯、阿里、网易企业邮箱，或自定义服务器。选择 SSL/TLS 或 STARTTLS 后自动建议端口，可继续修改。点击「验证并连接」直接测试并保存；「仅测试」不保存。收件成功但发件失败时保留仅收信连接。

设置 → 大模型：本地、云端各支持 3 个连接。Ollama、LM Studio 需先启动 OpenAI 兼容接口并安装模型；127.0.0.1 指邮件引擎所在环境，飞牛 Docker 容器访问宿主机服务需要改为容器可达的地址。云端选择对应服务后填写 API Key。点击「读取模型列表」或手动输入模型 ID；列表取自服务商，不代表每个模型都支持对话。自定义服务可粘贴 API 基址或完整的 /chat/completions 地址。保存前自动用合成文字验证，不会自动授权邮件内容。点击「分配任务授权」后按邮箱选择。密钥只在原有地址下沿用，切换服务须重新填写。

## Outlook.com 和 Microsoft 365

已有注册时：输入地址，选择 Microsoft 365 或 Outlook，点击「使用 Microsoft 365 登录」或「使用 Microsoft 登录」，在浏览器完成认证，10 分钟内返回应用即可。登录期间保持添加邮箱窗口打开。回调只返回到本机，Morr Mail 自动核验授权并连接。

应用 ID 属于客户端，不能从企业邮箱地址推算。本机优先使用已保存的应用 ID，其次读取 Windows 环境变量 MORR_MICROSOFT_CLIENT_ID 或 Android 企业托管配置 microsoft_client_id，最后使用发行者构建时在 server/oauth.py 指定的 BUNDLED_MICROSOFT_ID（默认空）。仅填公开 ID，不能填密钥。首次授权成功后保存到本机。

Windows 已安装 Azure CLI，且已登录正确组织的应用所有者可以点「自动查找应用 ID」。仅在本人拥有的注册中查找名称为 Morr Mail、移动桌面回调匹配、账户类型兼容的唯一应用。不匹配或存在多个时由 IT 确认。普通企业用户可以请管理员下发配置。此功能不会自动创建云端应用或代替组织审批。

仅当开发者或组织管理员需要新注册时：

1. 在 [Microsoft Entra 应用注册](https://entra.microsoft.com/) 注册应用，账户类型需覆盖要使用的个人账户或组织。Windows 和 Android 选择“移动和桌面应用程序”，添加确切的重定向 URI：`http://localhost:18787/oauth/callback`。设备端只填应用程序（客户端）ID，无需客户端密钥。
2. 配置 Office 365 Exchange Online 委托权限 IMAP.AccessAsUser.All、SMTP.Send，并允许 offline_access。确保邮箱启用 IMAP；工作或学校账户还可能需要管理员同意和启用 SMTP AUTH。
3. 在 Morr Mail → 设置 → 邮箱，选择 Outlook.com / Hotmail / Live 个人邮箱或 Microsoft 365 工作或学校邮箱，展开“使用公司提供的应用 ID”保存应用 ID，输入邮箱地址，点击登录，在 Microsoft 页面登录并同意授权。保持应用运行，10 分钟内回到原设备。两端分别操作一次。发件权限未通过时可先使用收件箱。
4. 飞牛独立运行 NAS Mail，另按[飞牛说明](飞牛安装与升级.md)配置 Web 回调与服务端密钥。

## 退出邮箱及清理下载

设置 → 邮箱 → 展开要操作的邮箱。仅本地试用 / 导入账户没有登录信息，不提供退出或清理下载操作。

- 退出邮箱：核对账号和待发数量后点「确认退出」。删除该设备保存的邮箱凭据，停止收发和监听。待发普通邮件退回草稿；正在发送或结果未知的记录需先核对。历史邮件正文仍可查看，需重新登录才能读取未固定的原件和附件。不会退出系统浏览器内的 Microsoft 或 Google 账户。在 NAS 网页退出邮箱会断开该 NAS 上的邮箱，其他独立客户端不受影响。
- 清理本地已下载邮件：在 Windows / Android 上选择全部可清理邮件、30 天前或 90 天前，核对数量并确认。只清理有下载记录的副本，保留草稿、关联事项、固定资料、星标、标签、备注、稍后处理和其他邮箱仍引用的附件。不会删除邮箱服务商上的邮件。手动导入、外部导出和备份文件不参与。清理后本机已读等状态不保留；原信若已从服务商删除，无法重新下载。释放的数据库空间优先供后续收信复用，磁盘文件大小可能不立即缩小。
- 已清理的远端 UID 会保留，同一目录普通同步不会立刻回填。重新登录后可点「允许重新下载历史邮件」，按同步策略逐批补回。服务商重建目录、修改服务器或其他目录中的重复副本可能触发重新下载。
- NAS 网页端的「清理本机邮件缓存」仅清理当前浏览器近期快照，不删除 NAS 数据，在线检索仍可找到原信。

## 大邮箱测试

使用 `python -m tools.benchmark_mail --count 100000` 在一次性临时库预置十万封合成邮件（短正文，无附件），再通过模拟 IMAP 拉取 200 封小邮件。Windows 本机 Python 3.12 测得：

|项目|耗时|
|---|---:|
|取最新 500 个 ID，同库强制原查询计划 / 优化计划|370.4 / 0.2 ms|
|工作台首次取数接口 / 无变更增量接口|57.6 / 24.8 ms|
|收件箱前 100 封含总数|27.6 ms|
|搜唯一项目编号 / 搜命中全部的“周报”|16.3 / 278.7 ms|
|模拟收信 200 封，5 批连续调用，每封单独提交|1.80 秒|
|同一事务重复提交上述 200 封|3.3 ms|

接口数据为 5 次中位数（“周报”3 次），包括本机 API 请求及响应解码，不含界面绘制。批量收信为单次计时，不含轮询间隔、网络、授权、下载耗时。测试没有从远端导入十万封邮件。真实同步一次优先检查最多 40 封新信；有新信积压且本批无错误时约 5 秒后继续。历史回填另受资源策略限制。

同一文件夹同步仍需列取远端 UID。大量附件会增加下载、解析和存储开销，工作台取最近 500 封的正文和附件元数据。安卓端搜索使用兼容模式，长正文、高频短词和耗电情况需真机测试。
