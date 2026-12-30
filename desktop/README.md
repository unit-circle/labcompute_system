# LabCompute 桌面客户端与 Ubuntu 试装

## 文件资源管理器

在「我的数据盘」中选择数据卷，上传数据集、模型或训练结果。同一账号的不同项目可以复用这些文件。容量数字是整盘当前可用空间，其他成员写入时也会变化。每个人只能读写自己的数据盘目录和获授权的项目。群主可另外从 `/` 浏览服务账号可访问的目录、文件名和属性，整机视图只读，个人数据盘目录受保护。

启用了 SSH 项目会话时，在数据盘里点击「复制 Jupyter 路径」，在新开的项目终端或 Notebook 中使用对应路径，例如 `/drives/data/datasets`。已有会话需保存工作并重新启动。入口由[服务器配置](../deploy/portal/README.md)决定。

## 更新 Windows 工作台

v0.1.13 及更早版本把旧界面内嵌在安装包中。第一次升级请保存工作、退出旧工作台，从[正式版](https://github.com/unit-circle/labcompute_system/releases/latest)下载新版 `LabCompute-Setup-x64.exe`。看到原安装目录后点击「立即升级」。若安装程序未识别旧目录，可以手动指定。无需卸载或重新分发实验室连接文件。

从 v0.1.14 起，进入「个人设置 → 应用更新」或点击顶部的更新图标。未连接服务器时可以在桌面连接页点「检查更新」。更新器直接访问 GitHub，读取正式版标签、指定的 Windows x64 安装包及其 SHA-256 摘要。便携副本需要先运行正式安装程序。

有新版本时先保存编辑内容，等待上传结束并关闭其他工作台窗口。点击「下载并更新」，校验完成后自行确认重启。重启会断开本机连接，保留本机设置和服务器文件。校验失败时请重试或重新下载正式版。桌面更新与 Ubuntu 门户升级独立，群主转移要求门户也具备对应接口。

## 工作台字体

在「个人设置 → 界面与语言 → 界面字体」中点选样式，工作台会即时预览并在本机记住选择。默认中文使用等线，英文和数字使用 Segoe UI Variable。也可切换到微软雅黑、Noto 黑体或宋体标题。缺少对应字体时会使用本机的替代字体。此设置不改变代码编辑器、终端和 Windows 系统字体。

## 群主远程开机

在 Windows 桌面工作台登录群主账号，打开「服务器管理 → 电源 → 配置 BMC」。填写管理控制器的 HTTPS 地址。控制器管理多个机箱时，填写目标机箱的完整 Redfish 系统地址。

默认使用 Windows 证书验证。若机箱使用自签名证书，先从可信渠道核对该机箱的 SHA-256 证书指纹，勾选「仅信任此机箱的 SHA-256 证书指纹」，粘贴完整的 64 位十六进制指纹。点击「验证证书」只访问管理口的 Redfish 服务入口，不发送账号密码。指纹只用于这个管理口，不会将证书导入 Windows。若证书过期或指纹不符，连接会被拒绝。换证后请重新核对并绑定。

首次绑定时，输入 BMC 用户名和密码。若希望免重复输入，在个人电脑上勾选「在此电脑启用一键开关机」。点击「查询机箱状态」，核对系统名称和路径，再点「保存此机箱」。已有绑定升级后只需在「配置 BMC」输入一次账号密码、勾选快捷操作并点击「验证并保存」。查询和保存都不会开关机。

启用快捷操作后，Windows 凭据管理器会为当前 Windows 用户保存此工作区、群主、机箱和证书策略对应的 BMC 登录信息。其他电脑需要单独启用。请勿在多人共用的 Windows 账号下启用。可在「配置 BMC」点击「关闭快捷操作并移除凭据」。退出工作台账号后，重新登录原群主账号才能恢复快捷操作。

- 主机离线时，在桌面连接页点「一键开机」。等待 Ubuntu 和 SSH 启动后重新连接。
- 在「服务器管理 → 电源」中，「一键开机」位于「配置 BMC」旁，「一键关机」位于「重启服务器」旁。关机倒计时为 5 秒，点原位的「取消关机」或离开电源页可取消。关机会中断任务和远程会话。客户端只请求 BMC 正常关机（`GracefulShutdown`），不支持时不会强制断电。收到回执表示控制器已受理，实际关机可能需要一些时间。已授权系统关机时，也可点关机按钮旁的下拉箭头选择「通过系统关机」。
- 未启用快捷操作时，客户端不保存 BMC 登录信息。在连接页选择「远程开机」，输入 BMC 凭据并查询状态。显示已关机时可点「开机」。网页端、系统关机和重启继续使用原授权流程。

管理口需要保留待机供电，并能从群主电脑访问。请为群主分配能读取机箱状态并控制电源的 BMC 账号。离线时由 BMC 验证开机权限，客户端无法获知其他电脑上发生的群主变更。更换群主时需同时撤销旧 BMC 账号的电源权限。

Windows 上双击 `LabCompute-Setup-x64.exe`。安装完成后，双击桌面的「LabCompute 工作台」，使用实验室服务器上的平台账号登录。登录页、工作区和 Monaco 编辑器随客户端安装。项目文件、Python 环境、GPU 和任务都来自当前连接的服务器。

首次使用 SSH 可从桌面连接页点「SSH 连接模式…」，填写已授权的服务器、登录名和本机身份文件。已有工作区配置的电脑在升级后首次打开时直接选择模式。以后可从「设置 → 连接与代理 → 配置连接」修改，或从「切换服务器」设置另一台服务器。

| 模式 | 使用方式 |
|---|---|
| 普通连接 | 使用工作台、项目终端和 Jupyter。 |
| 反向代理 | 当前项目的新终端及新内核通过本机 HTTP / Mixed 或 SOCKS5 代理联网。 |
| 本地转发 | 在项目会话中启动网页服务，通过「打开项目网页」在本机访问。 |
| 双向转发 | 同时启用项目代理和本地网页入口。 |

每台电脑按 SSH 工作区保存自己的模式和端口。打开「项目终端」或「连接 VS Code / PyCharm」时会将选定模式应用到该项目。已有内核或 shell 需要重新启动才能读取更新后的代理环境变量。每个客户端同时转发一个项目，选择其他项目、退出账号或关闭桌面端会释放当前转发。项目网页服务须运行在该项目的终端或内核中。反向代理使用已经在安装者电脑上运行的代理软件。

通过 SSH 接入时，桌面端读取当前 Windows 账号的 `%LOCALAPPDATA%\LabCompute\Desktop\ssh-workspace.json`。配置包含服务器的 `label`、`host`、SSH 登录名 `user` 和端口 `port`，以及转发端口 `localPort`、`remotePort`、已有 SSH 身份文件路径 `identityFile` 和 SSH 配置文件路径 `configFile`。使用前应在已有 SSH 连接工具中核对服务器指纹并完成公钥授权。打开工作台时会建立专用 SSH 通道，窗口标题显示目标服务器。使用已有 HTTPS 门户的电脑也可以在连接页输入服务地址。

在「我的项目」进入项目，「环境与软件包」可以切换服务器上的 Python 解释器并筛选已安装的包。代码文件在编辑器打开。「训练与日志」用于提交项目脚本，计算资源页显示服务器驱动、CUDA 信息及项目的 PyTorch 构建信息。

## 个人 AI 行内补全

安装向导支持选择当前 Windows 账号可写的程序目录。新电脑首次启动可使用本机的 SSH 工作区配置，也可以填写管理员提供的 HTTPS 地址。已保存的连接仍然优先。首次用成员账号登录时可以配置个人 AI Key，点「跳过，进入工作区」即可继续使用。

登录后打开「设置 → 个人 AI 补全」，或点击编辑器底部的 AI 状态。选择厂商，填写自己账号可用的模型 ID 和 API Key，然后勾选开启并保存。灰色建议出现后，按 Tab 接受，按 Esc 关闭。关闭 AI 后仍可使用项目的 Python 语义补全与定义跳转。

在「设置 → 个人 AI 补全」可编辑完整请求地址或恢复官方地址。OpenAI 支持 Responses 和 Chat Completions，请选择与服务端路径对应的格式。「测试 API 补全」使用当前填写值，保存后编辑器采用相同设置。密钥按账号、工作区、厂商和地址来源分别加密保存。切换到新的主机或端口后，填写该服务的密钥。

| 厂商 | 桌面端请求的官方地址 |
| --- | --- |
| DeepSeek | `https://api.deepseek.com/beta/completions` |
| OpenAI | `https://api.openai.com/v1/responses` |
| Anthropic | `https://api.anthropic.com/v1/messages` |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4/chat/completions` |
| Z.AI 国际站 | `https://api.z.ai/api/paas/v4/chat/completions` |

首次使用默认关闭。启用后，Windows 客户端直接向所配置的请求地址发送当前语言、光标前最多 3,000 个字符和后最多 1,000 个字符，使用该 API 账号的额度。密钥使用 Windows DPAPI 加密，分别绑定工作区服务器、LabCompute 登录账号、厂商和 API 地址来源。选择相应厂商并勾选「移除此地址已保存的密钥」即可清除。厂商的模型可用性和账户额度由个人 API 账号决定。

## 在独立目录试装后台

`LabCompute-Server-Test.tar.gz` 供 Ubuntu 测试。先使用普通测试账号，将压缩包放在一个新建的目录中。下列命令从该目录运行。需要 Python 3.10+、支持 venv 的 Python 安装、Node.js 24+ 和可访问的 Python 依赖源。Monaco 的浏览器资源与 Pyright 的 JavaScript 运行库已经随包提供。

```bash
tar -xzf LabCompute-Server-Test.tar.gz
cd labcompute-server
sha256sum -c SERVER-FILES.sha256 --quiet
node -e 'if (Number(process.versions.node.split(".")[0]) < 24) process.exit(1)'
python3 -m venv ../test-venv
../test-venv/bin/python -m pip install -r requirements.txt
../test-venv/bin/python -m labcompute --data "$(cd .. && pwd)/test-data" serve --local-setup --port 18748
```

保持服务运行，在服务器另一个终端用 `curl --fail http://127.0.0.1:18748/api/health` 检查状态。服务绑定本机回环地址。Windows 测试电脑可以通过已有 SSH 主机别名转发端口。将命令中的 `lab-test` 换成实际别名。

```powershell
ssh -N -L 127.0.0.1:18749:127.0.0.1:18748 lab-test
```

保持转发连接，在 Windows 客户端输入 `http://127.0.0.1:18749/`。首次可建立测试群主、创建成员账号和项目，核对编辑器、Python 选择及软件包清单。开发模式读取服务器上的本地解释器。要在目标机运行 GPU 任务和 Jupyter，还须配置项目运行身份、Slurm、GPU 绑定与受管解释器镜像。

## 正式部署与实机验收

正式部署沿用 [门户部署说明](../deploy/portal/README.md)、[项目身份和目录权限](../deploy/core/README.md) 和 [计算服务配置](../deploy/compute/README.md)。其中 Git 安装脚本使用审核过的 Git 提交；压缩包解压后的目录用于独立试跑。Ubuntu 目标服务器的三卡分配、账号间目录隔离和资源回收需要根据 [实机验收项](../docs/verification.md) 现场验证。

## 重新打包

从准备好的源码仓库构建 IDE 资源后，运行 `python desktop/package-server.py`。默认产物为 `.build/release/LabCompute-Server-Test.tar.gz`，可使用 `--output` 指定文件。打包器逐项校验归档内容，并在完成后打印文件数、大小与 SHA-256。

### 在 VS Code 或 PyCharm 使用服务器 Notebook

在「我的项目 → JupyterLab」选择 CPU、显卡、内存和时限，点击「启动会话」。状态变为「运行中」后点击「连接 VS Code / PyCharm」，复制当前项目的地址。在 VS Code 的 Notebook 右上角选择内核，进入「选择其他内核 → 现有 Jupyter 服务器」。PyCharm 在 Notebook 工具栏的 Jupyter 服务器设置中添加外部服务器。两者均可粘贴完整连接地址并选择项目内核。桌面工作台负责维持 SSH 隧道；在项目中停止会话会释放资源并使地址失效。IDE 使用服务器内核执行单元格，本地创建的 Notebook 由 IDE 保存到本地；在工作台 JupyterLab 中创建的 Notebook 和写入 /workspace 的运行结果保存在服务器项目目录。
