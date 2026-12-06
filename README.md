# LabCompute

LabCompute 是面向共享 Ubuntu 算力服务器的项目工作台。成员通过 Windows 桌面工作台连接自己的服务器，编辑代码、选择软件环境、提交 CPU/GPU 作业和启动 JupyterLab。资源页把作业、项目与节点采样关联起来。门户提供中英文界面、亮暗主题和全屏文件编辑器。

Windows 成员可以从 [GitHub Releases](https://github.com/unit-circle/labcompute_system/releases) 下载桌面安装程序，自选安装目录。首次打开时，工作台使用本机的 SSH 配置，或由成员填写管理员提供的 HTTPS 地址。登录成员账号后可以选填个人 AI Key，也可以跳过。实验室管理员需先部署服务并开通成员账号。[桌面安装与 Ubuntu 试装](desktop/README.md)

## 在本地打开

需要 Python 3.10 或更新版本；本地 wheel 解析使用 pip 22.2 或更新版本。以下 PowerShell 命令从仓库根目录运行，在独立虚拟环境中安装依赖。将 `$labData` 改成仓库外的私有绝对路径，用于长期保存账号、项目、安装包和运行记录。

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
| 软件包 | 群主或管理员可在公共库输入 `pip install 包名==版本` 下载适配服务端 Python 的 wheel，也可从 HTTPS 直链导入或上传 Python 发行包，给项目选用具体版本，复用只读公共环境 |
| 项目任务 | 提交 CPU 或 GPU 作业，沿用项目首选设备或单次指定 GPU，设置核数、内存和时长，查看排队原因、输出和取消任务 |
| JupyterLab | 自动分配或手动指定内存上限，以项目身份申请受调度的命名会话，在浏览器打开或复制账号专属的 PowerShell 命令，停止并释放资源 |
| 计算资源 | 按卡查看占用项目、账号和进程显存，按项目查看实际 CPU 核数、内存、已分配 GPU、采样来源和时间 |
| 账号管理 | 群主授予或撤销管理员身份；管理员管理普通成员的账号与同名目录；私有文件每次都按项目归属鉴权 |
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

运行本地测试：

```powershell
python -m unittest discover -s tests -v
```

新装 Ubuntu 节点的成员目录入口为 `/data/users/<账号>/`。正式服务使用 HTTPS、服务端会话和独立的非特权服务账户。生产数据、备份和服务凭据应放在仓库外。
