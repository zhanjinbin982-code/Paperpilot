# Paperpilot · 论文工作台

面向 Windows 的 PDF 阅读与翻译工具。在同一窗口连续阅读原文、对照译文、做批注，并就当前论文提问。

**[下载 Windows 安装程序](https://github.com/zhanjinbin982-code/Paperpilot/releases/download/v3.0.2/Paperpilot-Setup-Windows-x64.exe)** · [双栏翻译演示](#双栏翻译演示) · [从源码运行](#从源码运行)

## 双栏翻译演示

下面是沉浸全屏中的原文与译文对照。左侧是 PLOS 已发表文章的英文原版，右侧是对应页的中文节译。开启「联动滚动」，一侧滚动时另一侧会跟到同一页。

![Paperpilot 全屏双栏对照，左侧英文原文，右侧中文译文](docs/screenshots/dual-translation.png)

可用[英文节选 PDF](docs/demo/kass-2016-en-excerpt.pdf)和[中文节译 PDF](docs/demo/kass-2016-zh-excerpt.pdf)试用。先打开英文 PDF，在「全文翻译」里点「选择译文 PDF」载入中文版，再点「沉浸阅读」进入全屏。中文节译由项目演示制作，包含原文前两页中的部分内容。

## 全屏演示

打开论文后，点击「沉浸阅读」进入全屏。阅读区会收起导航和问答栏，通过顶部页码定位段落，按 `Esc` 返回工作台。

![Paperpilot 原生全屏模式，显示 PLOS 论文首页](docs/screenshots/fullscreen.png)

### 边看论文，边问问题

退出全屏后打开右侧「问答」。可附上当前页截图，回答中的页码可点击跳转。下图用预设问答展示界面。

![同一篇已发表论文与带页码引用的问答面板](docs/screenshots/paper-qa.png)

**演示论文** · Kass RE、Caffo BS、Davidian M、Meng X-L、Yu B、Reid N（2016），*Ten Simple Rules for Effective Statistical Practice*，PLOS Computational Biology 12(6), e1004961。© 2016 Kass et al.，按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 使用。截图展示原文在阅读器中的局部，另加 Paperpilot 界面与示例问答。[期刊原文](https://doi.org/10.1371/journal.pcbi.1004961) · [下载原版 PDF](docs/demo/kass-2016-statistical-practice.pdf)

## 安装

**自动更新从 3.0.2 开始提供。** 3.0.0 和 3.0.1 用户请先运行一次下方补丁。安装版启动时从 GitHub 检查新版，在后台下载并验证签名和 SHA-256，退出后安装。点击顶部「公告与更新」可以检查更新、立即升级并重启或关闭自动更新。网络连接失败时可在下次启动时重试。运行环境变化时请使用适配的完整安装程序。


| 使用情况 | 下载 |
| --- | --- |
| 第一次安装，或旧版依赖不完整 | [Paperpilot-Setup-Windows-x64.exe](https://github.com/zhanjinbin982-code/Paperpilot/releases/download/v3.0.2/Paperpilot-Setup-Windows-x64.exe) |
| 已通过安装向导装好旧版，且运行环境完整 | [Paperpilot-Update-Windows-x64.exe](https://github.com/zhanjinbin982-code/Paperpilot/releases/latest/download/Paperpilot-Update-Windows-x64.exe) |

适用于 Windows 10/11 x64。完整安装包含 Python 依赖、WebView2 安装组件、版面模型、字体和英文 OCR。双击安装程序，完成后从开始菜单或桌面快捷方式打开。旧用户先退出 Paperpilot，再运行补丁，安装器会检查并复用已有依赖。

首次使用可以打开演示 PDF 或内置练习 PDF。使用翻译或问答前，在「模型设置」连接自己的 Ollama，或填写阿里云百炼、千问 AI 平台、DeepSeek 或其他 OpenAI 兼容服务的 API Key。使用云服务时，相关文档内容会发送到所选服务。

## 能做什么

| 功能 | 使用方式 |
| --- | --- |
| 阅读与翻译 | 连续滚动、多标签、划词跟随翻译、全文翻译和原文译文双栏联动 |
| 标注与笔记 | 在页面上高亮、下划线、画笔和批注，将回答存为笔记，导出 Markdown 或 Word |
| 论文问答 | 流式显示，支持表格、公式、引用页码、会话历史和截图提问。截图解读需要支持视觉的模型 |
| 文献管理 | 分类、搜索、备份与恢复，并选择 2 至 5 篇论文生成对比表 |

## 从源码运行

需要 Windows 10/11 x64、[Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) 和 [uv](https://docs.astral.sh/uv/getting-started/installation/)。

```powershell
git clone https://github.com/zhanjinbin982-code/Paperpilot.git
Set-Location Paperpilot
uv sync --project distribution --locked
uv run --project distribution --locked python agent.py
```

`package_windows.py` 生成便携 ZIP，`build_installer.py` 使用 Inno Setup 生成完整安装包或更新补丁。运行 `uv run --project distribution python build_installer.py --help` 查看构建参数。更多说明见[发行包文档](distribution/README.md)。

## 许可证

Paperpilot 自有代码以 [AGPL-3.0](LICENSE) 开源。第三方组件沿用各自许可证。主要 PDF 依赖包括 [PDFMathTranslate-next](https://github.com/PDFMathTranslate/PDFMathTranslate-next)、[BabelDOC](https://github.com/funstory-ai/BabelDOC) 和 [PyMuPDF 与 MuPDF](https://pymupdf.io/licensing)，版本见 [uv.lock](distribution/uv.lock)。界面组件和字体的许可随 [第三方资源](desktop/vendor) 提供。
