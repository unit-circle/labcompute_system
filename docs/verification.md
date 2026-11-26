# 验证记录与实机验收

## 本地验证

2026-11-27 在 Windows 开发机运行了实际门户、独立测试数据库和 Chrome。测试使用 Python 3.11.9、FastAPI 0.115.6、Starlette 0.41.3、Pydantic 2.13.5、Uvicorn 0.32.1。开发机的 `nvidia-smi` 返回一张 NVIDIA GeForce RTX 5070 Ti，显存 16303 MiB。目标 Ubuntu 节点的三张 A100 尚待实测。

本次自动化回归包含 93 项 Python 测试，88 项通过，5 项按平台条件跳过，分别涉及 Unix 进程间备份锁、POSIX 链接、ACL、Linux cgroup v2 和 rootless Podman 源码构建。Chrome 的登录与全屏编辑验收、双项目资源页验收均已通过。

| 环节 | 本地取得的证据 |
| --- | --- |
| 登录与账号 | 通过独立 HTTP 会话创建首位群主、发放成员账号并更换初始密码。验证管理员层级、停用后旧会话失效、销户与清理失败重试。 |
| 项目与代码 | 浏览器验证本机默认 Python 版本，并用独立站点配置创建命名解释器项目。刷新环境页后所选版本与 API 一致。浏览器中从项目打开独立全屏编辑页，保存、更名、刷新、下载后核对内容。测试覆盖并发保存冲突、文件上传中断和不同账号请求私有文件被拒绝。 |
| 封面与依赖 | 私有图片仅项目所有者可读。向真实 API 上传 wheel，核对下载字节；公共环境被两个账号复用，私有依赖只进入所属项目。从 URL 导入使用替代的 HTTPS 源站传输测试，涵盖真实导入和存储路径；中断、响应截短及超限均能保留原选择，同一链接可重试。 |
| GPU 与 CPU | 六个已登录会话并发读取本机 GPU 的同一份采样，设备 UUID、型号与总显存和独立运行的 `nvidia-smi` 相符。在测试调度器下，两个账号的六个并发 HTTP 请求只触发一轮 Slurm 查询、cgroup 读取和 GPU 采集。用两个项目、不同作业的受控样本检查 GPU 归属、CPU 用时差、外部进程、缺失值和过期指标。真实 Linux cgroup 用例保留在测试集中。 |
| 调度与开源组件 | 使用测试调度器覆盖幂等提交、取消、故障后重试及重启恢复。核对训练脚本和 Jupyter 启动命令固定同一 SIF，并验证配置漂移会阻止新启动。使用本地 HTTP 服务验证 JupyterHub 命名会话、Portainer 的受管容器、镜像和 GPU 绑定，以及 Prometheus 采样协议。Open OnDemand 桥接校验身份映射与项目授权。 |
| 运维与恢复 | 用临时数据根执行备份与恢复，核对文件摘要、数据库、旧会话失效及损坏归档被拒绝。本地浏览器测试覆盖桌面编辑和手机宽度下的成员导航。使用受控 GPU 样本验证了手动刷新和 15 秒自动刷新后的键盘焦点、详情展开及新读数。 |

后端回归命令是 `python -m unittest discover -s tests -v`。浏览器验收使用独立临时目录与随机端口，可以在未初始化正式数据目录时重复运行。[浏览器验收说明](../tests/browser.md)

## Ubuntu 与三张 A100

需使用获准的测试节点、测试账号和目录。先记录 OS、GPU 驱动、CUDA、Slurm、Apptainer、JupyterHub、Podman、Portainer 与监控组件的实际版本，记录三个 GPU UUID 与 Slurm GRES 的对应关系。联调按以下顺序进行。

| 验收环节 | 操作与通过条件 |
| --- | --- |
| 目录与运行身份 | 在可丢弃的 Ubuntu 实例运行 Unix UID 验收脚本。在目标机用两个测试成员创建项目，核对账号同名目录、项目 UID 和 ACL。自己的作业可读写嵌套目录、可读取私有环境；其他项目身份无法读。管理员通过网页管理账号时无法列举、读取或改写成员文件。 |
| 软件包 | 由管理员通过 HTTPS 镜像导入一份新包，成员上传私有 wheel，从两个项目导入同一公共版本，再在一个项目中安装不同版本。在不同解释器的项目中分别从实际作业和 Jupyter 打印 Python、PyTorch 版本及模块位置，核对运行时一致性和只读权限。另测大文件、缺依赖、目标盘配额、源码包构建失败和重试。 |
| CPU 与 GPU 归属 | 同一成员创建两个项目，一个提交 CPU 任务，另一个运行 GPU 测试任务。再由第二个成员并行使用另一张 GPU，轮换覆盖三张卡。对照 Slurm 作业号、分配回执、GPU UUID、宿主 PID 和原始 cgroup 计数；CPU 项目应有实际核数和内存，GPU 项目应有正确的卡与进程显存。记录两次采样间隔以及驱动报告的缺失值。 |
| 时序与异常 | 在允许范围内将一张卡上的两个受管进程与空闲卡、外部进程分别核对。比对 `nvidia-smi`、DCGM、Prometheus、Grafana 和门户的单位、时间戳。短暂停止测试采集器，核对页面显示缺失或过期并在恢复后更新。 |
| 调度与恢复 | 提交超过测试队列可用资源的作业，确认排队、开始、退出、取消及日志。运行中重启门户，核对现有作业和环境版本仍对应原项目。模拟调度不可用，验证没有重复作业，账号清理可重试。 |
| Jupyter 与 Open OnDemand | 使用账号对应命令打开项目命名会话，核对当前用户、工作目录、包版本、GPU 可见范围。分别测试手动停止、空闲回收和撤销账号。由 OOD 对同一项目提交及取消作业，验证队列与门户一致。 |
| 服务器管理 | 在指定的无业务测试 unit 和带平台标签的测试容器验证启停、权限与审计。核对成员和管理员均无法经运维入口取得其他项目内容。电源操作仅在另行安排的维护窗口测试。 |
| 备份与交接 | 停止门户、OOD 和项目写入方，在独立空目录恢复备份。核对 SQLite、项目 ACL、运行 UID、私有库和计算登记；重新登录后实际运行一份恢复的 CPU 测试项目。 |

记录作业号、匿名化项目标识、对应设备 UUID、时间区间、观测值和服务状态。完成上述联调后再记录上线日期及生产域名。

[Ubuntu 部署](../deploy/portal/README.md) · [Unix 身份验收](../deploy/core/README.md) · [调度与 Jupyter](../deploy/compute/README.md) · [备份与恢复](../deploy/core/backup.md)

## 两个项目与原始计数的实机对照

在获准的测试成员账号下创建两个专用项目，各保持一个运行中的作业。第一个只申请一核 CPU；第二个申请一张 GPU，并选用与节点驱动匹配的 PyTorch 环境。让两个作业维持约三分钟稳定负载，可分别将以下内容保存为各自的 `verify.py`。两边的超时都设置为 5 分钟，取得结果后可以从网页取消。

```python
# CPU 项目
import time
end = time.monotonic() + 180
while time.monotonic() < end:
    sum(x * x for x in range(4096))
```

```python
# GPU 项目，应运行在已经分配的单卡上
import time
import torch
x = torch.randn(1024, 1024, device="cuda")
end = time.monotonic() + 180
while time.monotonic() < end:
    torch.mm(x, x)
    torch.cuda.synchronize()
```

从这两个项目页面取得项目 UUID 和 Slurm 作业号。在门户采样所在的 Ubuntu 节点执行以下命令，交互输入测试成员的门户密码。验证程序读取 `squeue`、`cpu.stat`、`memory.current`、`nvidia-smi` 和对应进程的 `/proc/<pid>/cgroup`。运行它的运维身份需能读取这两个测试作业的状态。命令不会创建、停止或删除作业。

```sh
python tests/ubuntu_live_resources.py --origin https://labcompute.cc.cd --username "$TEST_MEMBER" \
  --cpu "$CPU_PROJECT_UUID" "$CPU_SLURM_ID" --gpu "$GPU_PROJECT_UUID" "$GPU_SLURM_ID"
```

默认核对三张 A100，可用 `--expect-count` 与 `--expect-model` 在其他 GPU 测试节点指定硬件。通过时输出 JSON，包含采样时刻、设备 UUID、两个作业的实测 CPU 和内存、GPU 作业的 PID 与显存。运行中断、过期或缺失的样本、错误归属和超出容差的读数都返回非零退出码。采样预热后等待约六秒，验证程序按门户返回的每个作业实际 CPU 测量区间，对齐节点的原始计数器。将上述核对在三张卡上分别做一次，另行检查停用和空闲回收。
