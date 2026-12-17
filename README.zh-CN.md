<img src="apps/desktop/build/icon.png" alt="StarAI" width="80" />

# StarAI 桌面版

[English](README.md) · **[下载 StarAI](https://starlinkaisite.com/download)** · [查看更新说明](https://github.com/gexing521/StarAi/releases/latest)

StarAI 是一款能直接处理项目文件的桌面 AI 助手。打开一个文件夹，你就可以让它讲解代码、起草文档，也可以给它一张参考图，做成一段短视频。

## 下载安装

在[官方下载页](https://starlinkaisite.com/download)选择你的系统即可。如果从 [GitHub Releases](https://github.com/gexing521/StarAi/releases/latest) 下载，请在 **Assets** 中选择：

| 系统 | 选择哪个文件 |
| --- | --- |
| Windows | 常规安装选 `StarAI-Setup-…exe`；不想安装则选 `StarAI-Portable-…exe` 便携版。 |
| macOS | Apple 芯片选 `arm64.dmg`，Intel 芯片选 `x64.dmg`。打开后将 StarAI 拖入「应用程序」。 |
| Linux | 按架构选择 `x86_64` 或 `arm64` 的 AppImage，也可以使用适合发行版的 `.deb` 或 `.rpm` 包。 |

## 第一次使用

1. 打开 StarAI，登录 StarAI 账号；也可以在「设置 → 模型」中配置自己的模型服务。
2. 打开项目文件夹，新建对话。先试一个不改文件的任务：**「读一下这个项目的 README，告诉我怎么运行，先不要修改文件。」**
3. 如果想试试视频，附上一张参考图：**「用这张图做一段 5 秒的短片，镜头缓缓推近。」** 登录 StarAI 账号后即可生成图像、视频、配音和音乐，无需另填 API 密钥。生成可能产生费用。

项目文件保存在你选择的本地文件夹中。使用云端模型时，提示词和任务涉及的文件内容可能会发送给相应的模型服务商。

## 反馈与致谢

遇到问题？请在 [GitHub Issues](https://github.com/gexing521/StarAi/issues) 附上 StarAI 版本、操作系统和复现步骤。当前发布系列：**0.0.x**。

StarAI 基于 [PI-Desktop](https://github.com/vastsa/PI-Desktop) 开发。许可条款见 [GNU LGPL v3.0](LICENSE)。
