# LabCompute

面向实验室共享 Ubuntu GPU 服务器的项目工作台。成员从 Windows 进入项目，管理代码、环境和数据，提交训练任务或启动 JupyterLab。管理员在同一处查看 GPU 占用、维护公共软件库和管理账号。

[下载 Windows x64 安装包](https://github.com/unit-circle/labcompute_system/releases/latest/download/LabCompute-Setup-x64.exe) · [全部发行文件](https://github.com/unit-circle/labcompute_system/releases/latest) · [Ubuntu 部署](deploy/portal/README.md) · [桌面端使用指南](desktop/README.md)

![LabCompute 浅色仪表盘，展示最近项目、训练任务、Jupyter 会话和三张 GPU 的显存用量](docs/screenshots/dashboard.png)

## 第一次使用

| 你的角色 | 从这里开始 |
| --- | --- |
| 成员 | 在 Windows 上安装 `LabCompute-Setup-x64.exe`，打开工作台，选择「导入实验室连接文件」，导入群主私下提供的 `.labconnect`。用自己的平台账号和临时密码登录，按提示修改密码。 |
| 群主 | 在「实验室管理 → 账号与角色」创建成员，在「成员接入」获取连接文件。请分别发放账号凭据和连接文件，妥善保管维护私钥。 |
| 主机维护者 | 先按 [Ubuntu 部署步骤](deploy/portal/README.md) 准备门户和运行身份。启用连接文件前需配置受限 SSH 转接。按实验室实际需要接入 [作业调度和 Jupyter](deploy/compute/)。 |

连接文件用于建立到实验室的通道，成员还需具备网络可达性和有效平台账号。已有 HTTPS 门户或独立 SSH 配置的成员可选择对应方式连接。

## 界面预览

| 项目文件与代码预览 | 环境与软件包 |
| --- | --- |
| [![在文件列表旁查看带行号的代码并打开编辑器](docs/screenshots/project.png)](docs/screenshots/project.png) | [![在项目中查看 PyTorch 的版本和构建选项](docs/screenshots/environment.png)](docs/screenshots/environment.png) |
| **文件资源管理器** | **账号与角色** |
| [![群主在启用主机目录浏览后查看目录和文件名](docs/screenshots/files-dark.png)](docs/screenshots/files-dark.png) | [![按角色和状态筛选成员、创建账号和交接群主](docs/screenshots/roster.png)](docs/screenshots/roster.png) |
| **应用更新** | **群主转移确认** |
| [![在个人设置中查看当前桌面版本和稳定版](docs/screenshots/updates.png)](docs/screenshots/updates.png) | [![复核接任者身份、权限变化并验证当前群主密码](docs/screenshots/transfer.png)](docs/screenshots/transfer.png) |

截图来自离线预览和隔离测试工作台。账号、项目、节点读数和更新响应均为演示数据。点击缩略图可查看原图。主机目录浏览默认关闭，需在 [Linux 门户](deploy/portal/README.md) 上单独启用，仅向符合条件的群主展示目录元数据。

## 更新与交接

- **Windows 工作台**　从 v0.1.14 起，点击右上角更新图标或打开「个人设置 → 应用更新」。检查正式版、下载并校验安装包，确认后重启工作台。v0.1.13 及更早版本需先退出旧工作台，运行一次新版安装包并沿用原目录。桌面更新不会升级 Ubuntu 服务。
- **转移群主**　桌面和门户均升级后，现任群主在「实验室管理 → 账号与角色 → 转移群主」选择已启用且已修改初始密码的成员或管理员。核对账号、输入本人登录密码并确认。原群主转为管理员，双方重新登录。项目和任务归属保持不变。个人目录、个人 Jupyter、SSH 与 BMC 权限请参阅[交接边界](docs/design.md#群主交接)。

## 在本地打开

需要 Python 3.10 或更新版本。本地 wheel 解析使用 pip 22.2 或更新版本。以下 PowerShell 命令从仓库根目录运行，在独立虚拟环境中安装依赖。将 `$labData` 改成仓库外的私有绝对路径，用于长期保存账号、项目、安装包和运行记录。

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
$labData = Join-Path $env:LOCALAPPDATA 'LabCompute\data'
.\.venv\Scripts\python.exe -m labcompute --data $labData serve --local-setup
```

打开 [本地工作台](http://127.0.0.1:18747/)，首次启动时创建唯一群主。已开通的账号直接登录；新成员首次登录要把管理员发放的临时密码换成自己的密码。项目与文件保存在服务端数据目录，刷新或重启后仍可使用。[界面演示](http://127.0.0.1:18747/preview/)单独使用浏览器示例数据。

## 日常使用

| 入口 | 可完成的操作 |
| --- | --- |
| 我的项目 | 新建项目、选择站点提供的 Python 和 PyTorch 版本、选择或上传封面、浏览子目录、上传和下载文件、全屏编辑、处理保存冲突、查看图片和长日志、下载模型文件 |
| 文件资源管理器 | 浏览项目目录，新建、上传、下载、重命名、编辑和删除文件。按 `/` 搜索当前目录，复制路径供远程开发使用 |
| 软件包 | 群主或管理员可在公共库输入 `pip install 包名==版本` 下载适配服务端 Python 的 wheel，也可从 HTTPS 直链导入或上传 Python 发行包，给项目选用具体版本，复用只读公共环境 |
| 项目任务 | 提交 CPU 或 GPU 作业，沿用项目首选设备或单次指定 GPU，设置核数、内存和时长，查看排队原因、输出和取消任务 |
| JupyterLab | 自动分配或手动指定内存上限，以项目身份申请受调度的命名会话，在浏览器打开或复制账号专属的 PowerShell 命令，停止并释放资源 |
| 计算资源 | 按卡查看占用项目、账号和进程显存，按项目查看实际 CPU 核数、内存、已分配 GPU、采样来源和时间 |
| 账号管理 | 群主任免管理员或交接群主身份。管理员管理普通成员账号。访问私有文件时按项目归属鉴权 |
| 服务器管理 | 查看 CPU、内存、磁盘、各网卡的连接状态、实时收发速率和累计流量，操作授权的 systemd 服务与受管 Portainer 容器，核对镜像、容器 GPU 绑定与操作记录 |

本地模式可直接使用账号、文件、图片、软件库和当前机器支持的读数。启动训练或 Jupyter 会话需要已配置的 Linux 项目运行身份、Slurm 及相应适配器。未配置时，界面显示该能力的状态。

## 部署与验证

- [总体设计与数据边界](docs/design.md)
- [Ubuntu 门户、反向代理与软件环境](deploy/portal/README.md)
- [项目运行身份和目录权限](deploy/core/README.md)
- [停机备份与恢复](deploy/core/backup.md)
- [作业调度、JupyterHub 和 Open OnDemand](deploy/compute/)
- [DCGM、Prometheus 和 Grafana](deploy/monitoring/README.md)
- [验证范围与实机验收](docs/verification.md)
- [自动化浏览器验收](tests/browser.md)

在仓库根目录运行本地测试。

```powershell
python -m unittest discover -s tests -v
```

新装 Ubuntu 节点的成员目录入口为 `/data/users/<账号>/`。正式服务使用 HTTPS、服务端会话和独立的非特权服务账户。生产数据、备份和服务凭据应放在仓库外。
