# Paperpilot · 论文工作台

适用于 Windows 10/11 的 Intel 或 AMD 64 位电脑。

1. 双击 `Paperpilot-Setup-Windows-x64.exe`，按向导点击「安装」。安装包包含 Python 翻译依赖。系统缺少 WebView2 时，向导会联网安装 Microsoft 提供的运行时。
2. 点击「完成」打开 Paperpilot。首次启动会先介绍阅读功能，可直接打开示例 PDF 练习划词，也可以跳过并在「使用帮助」中重开。之后启动会恢复上次阅读的论文和页码，可在「阅读外观」关闭。顶栏左边的按钮可收起或展开侧栏。
3. 点击「阅读外观」切换纸面主题、色觉辅助、状态栏和阅读伙伴。「沉浸阅读」进入全屏，按 `Esc` 退出。柯基墨墨会在主界面主动冒泡聊论文、说俏皮话或提醒休息。天气默认使用成都，可在「阅读外观」更改城市或清空后关闭。
4. 使用 AI 功能前，在「模型设置」填写自己的 API Key 与对应基础地址，或选择 Ollama。默认模型为阿里云百炼的 `qwen3.8-max`。测试连接后点「保存并使用」。
5. 划选 PDF 原文即可高亮、划线、写批注或翻译。点击已有标注可改色、编辑或删除，也能使用「橡皮」和「清本页」。在「配色」里选择默认高亮色、笔色和粗细。按 `Ctrl+Z` 撤销、`Ctrl+Y` 重做。点击「导出」保存带标注的 PDF 副本。
6. 使用云服务时，翻译选区、生成摘要或问答所需的原文会发送到所选服务。问答还可主动附上页图。首次全文翻译会按需下载版面模型和字体，首次识别扫描页会下载英文 OCR 模型。

单篇全文翻译完成后会自动打开双栏。拖动分隔线可调整原文、译文和问答的大小，双击恢复默认。问答支持表格、公式、图片预览、流式输出和停止生成。推理强度由当前模型决定，模型返回的思考内容可以展开。模型设置可选常用模型，也可刷新接口目录或直接填写名称。

已通过完整安装包安装的用户可先运行 `Paperpilot-Update-Windows-x64.exe`。小更新包复用已有翻译依赖，依赖不匹配或使用便携版时可用完整版。沿用原安装路径可继续使用模型配置、笔记、文献库和译文。新版内容会在主界面显示气泡预览，也可以从顶栏「公告」查看。

### 模型服务

| 服务 | 接入方式 |
| --- | --- |
| Ollama | 使用自己的 Ollama 实例。本机部署可安装 Ollama 后运行 `ollama pull qwen3.5:4b`。也可填已有的自部署地址与模型。 |
| DeepSeek API | 输入自己的 DeepSeek API Key，默认模型为 `deepseek-flash`。 |
| Qwen API · 阿里云百炼 | 从百炼控制台复制同地域的 OpenAI 兼容地址，填写自己的百炼 API Key。`qwen3.8-max` 支持原生视觉理解。 |
| Qwen API · 千问AI平台 | 输入自己的按量付费 API Key，默认模型为 `qwen3.7-plus`。 |
| 自定义 · OpenAI 兼容 | 填写服务的兼容基础地址、模型名称和 API Key。 |

勾选「在此 Windows 账户保存密钥」后点「保存并使用」，密钥会加密保存在当前 Windows 账户中，下次启动自动读取。地址和模型可继续编辑，保存的密钥对应原服务地址。可在同一处清除密钥，或取消勾选后只在当前会话使用。也可使用 `BAILIAN_API_KEY`、`DEEPSEEK_API_KEY`、`DASHSCOPE_API_KEY` 或 `PAPERAGENT_COMPATIBLE_API_KEY` 环境变量。

分发包自带通用术语和提示词，可在「术语记忆」调整。

安装目录下的 `outputs` 保存译文和任务记录，可以从「任务历史」打开。模型连接、主题、阅读位置、批注、笔记与摘要保存在 `%LOCALAPPDATA%\PaperAgent`。可在 Windows 的「已安装的应用」中卸载 Paperpilot。

使用便携 ZIP 时，完整解压后双击 `start.cmd`。首次启动会联网准备同一套依赖。

### 百炼 API Key 与免费额度

应用左侧的「使用帮助」包含完整步骤。完成阿里云实名认证后，在华北2（北京）开通百炼，在「API Key」页面创建密钥，再复制同一工作空间的 OpenAI 兼容基础地址。回到 Paperpilot，填入密钥、地址和模型 Code，测试后保存。[阿里云百炼控制台](https://bailian.console.aliyun.com/) · [北京地域 API Key 页面](https://bailian.console.aliyun.com/cn-beijing/model/settings/api-key) · [小红书 · 大模型调用入门](https://xhslink.cn/o/ANYVsPybSVM) · [百炼 API Key 官方指南](https://help.aliyun.com/zh/model-studio/get-api-key)

首次开通的免费额度会自动发放。提供试用的模型通常各有 100 万 Token，一般有效 90 天。到控制台的「免费额度」按完整模型 Code 查余量和到期时间。只想使用免费额度时，可以为目标模型开启「用完即停」。[百炼新人免费额度](https://help.aliyun.com/zh/model-studio/new-free-quota)

符合条件的在校生完成阿里云学生认证后，可在「学生权益」申请 300 元抵扣券。领取名额和适用账单请查看官方活动页面。[云工开物学生权益](https://university.aliyun.com/)

### 组件来源

分发包使用独立 CPython 3.12.13 的 Windows x64 发布版，许可证在 `runtime` 目录。安装版预先安装 `requirements.txt` 中固定版本和校验值的依赖。便携 ZIP 首次运行优先从清华 PyPI 镜像下载，失败时切换到 PyPI 官方源。[CPython 构建发布页](https://github.com/astral-sh/python-build-standalone/releases/tag/20260310) · [清华 PyPI 镜像](https://mirrors.tuna.tsinghua.edu.cn/help/pypi/)

如果 PDF 翻译报告 ONNX Runtime 的 DLL 加载失败，请安装 Microsoft Visual C++ v14 x64 运行库后重试。[Microsoft 官方下载](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist/)

桌面界面使用 Microsoft Edge WebView2 Runtime。如果系统缺少该组件，可以安装 Microsoft 的 Evergreen Runtime 后再启动。[Microsoft Edge WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)

各平台的密钥和端点说明。[阿里云百炼](https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope) · [千问AI平台](https://platform.qianwenai.com/docs/api-reference/preparation/api-key)
