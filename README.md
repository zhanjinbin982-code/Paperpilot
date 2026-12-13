# Paperpilot · 论文工作台

Windows 桌面应用。在同一个窗口连续阅读 PDF、对照译文、划词翻译、做批注，并向模型提问。

- **阅读与标注** · 原文与译文双栏联动，多标签，截图，高亮、批注和手绘。
- **文献问答** · 流式回复、公式和表格、页码引用、对话历史、回答转笔记。
- **文献管理** · 收藏和分类，多篇文献对比，本地备份与恢复，笔记导出 Markdown 和 Word。
- **模型服务** · 支持 Ollama、DeepSeek、阿里云百炼、千问 AI 平台和 OpenAI 兼容接口。

## 从源码运行

需要 Windows 10/11 x64、[Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) 和 [uv](https://docs.astral.sh/uv/getting-started/installation/)。

在仓库根目录执行。

```powershell
uv sync --project distribution --locked
uv run --project distribution --locked python agent.py
```

首次打开可用内置练习 PDF 测试阅读和批注。使用 AI 功能时，在「模型设置」连接自己的 Ollama 或填写云服务的 API Key。选择云服务后，问答、截图或翻译涉及的文档内容会发给该服务。桌面界面可将密钥加密保存在当前 Windows 账户。

## 构建 Windows 安装包

`package_windows.py` 生成便携 ZIP，`build_installer.py` 使用 Inno Setup 生成完整安装包或更新补丁。通过 `uv run --project distribution python build_installer.py --help` 查看编译器、WebView2 和离线资源参数。应用内使用帮助和 [发行包文档](distribution/README.md) 有更多使用说明。

## 许可证

Paperpilot 自有代码以 [AGPL-3.0](LICENSE) 开源。第三方组件使用各自的许可证。

- PDF 翻译与渲染依赖 [PDFMathTranslate-next](https://github.com/PDFMathTranslate/PDFMathTranslate-next)、[BabelDOC](https://github.com/funstory-ai/BabelDOC) 和 [PyMuPDF](https://pymupdf.io/licensing)。
- [App Craft Pro](desktop/vendor/app-craft-pro/LICENSE)、[markdown-it](desktop/vendor/markdown-it/LICENSE)、[KaTeX](desktop/vendor/katex/LICENSE) 和[界面字体](desktop/vendor/paperpilot-sans/OFL.txt)的许可随相应资源提供。
