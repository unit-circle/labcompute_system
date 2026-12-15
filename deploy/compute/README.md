# 单机 Ubuntu 计算服务接入

本目录面向同一台 Slurm 提交节点与计算节点（实验室 NF5468M6）。门户本机读取该节点的 cgroup 和 NVIDIA 设备，因此多节点部署需为每个节点另设采集代理。默认不开启作业执行。先验证账号和项目目录，再配置以下组件。保留已有 Slurm、网络和身份配置，在维护窗口把所需条目合入现场配置。

## 1. 调度器和项目身份

使用支持 cgroup v2 的 Slurm 版本（cgroup/v2 插件从 22.05 起提供），并核对该版本对应的官方文档。Ubuntu 22.04 自带的软件源版本未必提供此插件。Slurm 需要正常运行的 slurmctld、slurmd、Munge、slurmdbd 和可用的 accounting 存储。单机部署仍然需要 accounting，本系统用它恢复已退出作业的最终状态。

通过 slurm.conf 配置 select/cons_tres、任务和进程跟踪 cgroup、CPU/内存/GPU 资源、项目账户及 QOS 限额。选择现有可用的 research 分区，在 GPU 节点配置三张卡的 GRES。启用 AccountingStorageEnforce=associations,limits，使用 QOS 时同时启用 qos 约束。Slurm 公平共享、默认队列时限、每账号/用户的并发与 GPU/内存限制由集群管理员配置。门户还独立限制每个成员同时活动的作业数。把 slurm-cgroup.conf.example 对照当前版本合入 cgroup.conf，并检查 /proc、cgroup v2、ConstrainDevices 的可见性与设备拒绝行为。强制任务按 CPU/内存而非仅按线程编号计费。

项目数据布局与 deploy/core 共享。每个项目的 UUID 派生独立运行 UID 和组，服务端根据请求所属项目选择这个身份。准备系统组 labcompute-workers，并先在目标 Slurm 集群创建共享记账账户。

在 slurm.conf 和 slurmdbd.conf 中分别设置 PrivateData=jobs，已有其他限制可追加保留。两处配置由不同守护进程读取。门户按项目 UID 查询 Slurm，仍可显示其获准的资源汇总。每次提交 Python 作业和 Jupyter 前，broker 都会检查正在运行的控制器和记账服务，确认均限制他人作业可见性。

AccountingStoreFlags 可留空，也可按需选择 no_stdio、job_comment、job_extra、job_kv 和 resv_kv。门户不向 comment、extra 或 kv 提交脚本路径、参数或凭据。job_env 会归档 Jupyter 单用户进程凭据，job_script 会归档脚本路径和参数，broker 会拒绝这两个标志及 all。出现新版本未知字段时，应先核对存储内容再加入兼容名单。无法核实生效配置时，提交会返回错误，现有任务的查询与取消仍可用。调度器运行期间持有的作业环境、内部 spool 和日志仅限受信任的主机及调度服务身份访问。在作业运行期间保持上述限制生效。

网页群主和管理员可执行门户提供的受限管理操作。为这些网页身份配置 Cockpit、Grafana 或 OOD 登录时，只授权相应操作或指标。成员文件、笔记本日志、系统 journal、备份、Slurm 记账库、Operator/Administrator 和项目账户 Coordinator 属于独立的主机运维权限。门户账号无需加入 root、sudo、adm、systemd-journal 或 Docker 管理组。反向代理访问日志对项目文件路径和带认证参数的 URL 做脱敏，或关闭相关路径的访问日志。

下表列出的文件由 root 持有，组和其他账号只读。

| 源文件 | 安装位置和模式 |
|---|---|
| labcompute-slurm | /usr/local/libexec/labcompute-slurm，0755 |
| 仓库的 `labcompute/runtimes.py` | `/usr/local/libexec/labcompute-runtimes.py`，root:root 0644。安装或更新 broker 时同步此文件，所有父目录须由 root 管理且组和其他用户不可写。 |
| labcompute-project-slurm | /usr/local/libexec/labcompute-project-slurm，0755 |
| allocation-hook | /usr/local/libexec/labcompute-allocation，0755 |
| compute-runtime.example.json | 编辑后放到 /etc/labcompute/compute-runtime.json，0644 |
| prolog 和 epilog | 合入计算节点的 Slurm Prolog/Epilog 调用链，置于 root 所有的目录，0755 |

配置中的 data_root、cluster、account、partition、node 都要与现场值一致。安装 compute-runtime.json 后，项目身份 helper 会添加该项目到 labcompute-workers 并建立 Slurm association。删除时先回收作业，再移除 association、日志和运行身份。对已存在的正式项目，由管理员核对 UUID 和项目归属，然后用 labcompute-fs 的 create 操作补齐对应身份。无特权模式创建的测试项目应在新的测试存储根中验证，切换生产模式前检查数据权限。

创建独立的节点本地 spool 路径 /var/spool/labcompute-jobs，使它为 root 所有的黏滞目录（例如 1733）。计算节点、门户、Hub 的调度 helper 必须都看见这一相同路径。每个项目的日志子目录是运行 UID 私有的。把所需 spool 加到 service 的可写路径中。服务根目录、private 数据和凭据不得挂载进容器。

通过 visudo 验证的授权仅涵盖如下非特权目标组及固定命令。将 jupyterhub 替换为实际专用 Hub 服务账号：

    labcompute ALL=(%labcompute-workers) NOPASSWD: /usr/local/libexec/labcompute-slurm preflight, /usr/local/libexec/labcompute-slurm submit, /usr/local/libexec/labcompute-slurm query, /usr/local/libexec/labcompute-slurm cancel, /usr/local/libexec/labcompute-slurm logs
    jupyterhub ALL=(%labcompute-workers) NOPASSWD: /usr/local/libexec/labcompute-slurm hub-submit, /usr/local/libexec/labcompute-slurm query, /usr/local/libexec/labcompute-slurm cancel

调度 broker 复核当前 UID、项目 UUID、账号目录、镜像与环境路径。将镜像放到 root 管理的固定路径 /var/lib/labcompute-images/research.sif，文件及所有父目录均须无符号链接，组和其他账号不可写。门户的 /opt/labcompute 是发布版本切换用的符号链接。Slurm 挂载项目目录为 /workspace，将选定的 Python 环境作为只读 /lcenv/N 挂载。普通作业接受项目内的 .py 路径和参数数组。镜像中 Python 的 ABI、平台、glibc 和 CUDA 必须与选择的 wheel 匹配。用 container.def 在准备镜像的环境构建、锁定和测试镜像版本。同一个项目的作业与 Jupyter 使用同一份镜像。

### 为项目提供多个 Python 版本

在 `/etc/labcompute/compute-runtime.json` 保留站点的完整 Slurm 配置。顶层 `image` 为默认 Apptainer 镜像，`python` 可声明其中的版本。在 `runtimes` 中为其他版本各登记一项。以下是字段示例，部署时填入已经验证的本地 SIF 路径和实际 Podman 镜像摘要。

```json
{
  "python": "3.11",
  "runtimes": {
    "py312-cuda": {
      "python": "3.12",
      "image": "/var/lib/labcompute-images/research-py312-v1.sif",
      "build_image": "registry.example.org/lab/python-build@sha256:<实际的64位摘要>"
    }
  }
}
```

用户创建项目时能看到站点已配置的版本。新命名环境固定解释器版本、SIF 路径和构建镜像摘要。同一软件包可按解释器分别构建和缓存，在兼容项目之间复用。站点应使用只读、按发布版本命名的 SIF；更新时登记新 ID 和新路径，并保留仍有项目使用的旧版本。若项目引用的原配置发生变化，门户会提示运维恢复原版本。正式构建启动时会核对镜像内的 Python 版本。验收时在同一项目的 Slurm 作业和 Jupyter notebook 中均运行 `import sys; print(sys.version)`，比对两处与门户所选版本，再导入选定的 PyTorch 版本。

## 2. 真实 GPU 绑定与 CPU 计量

启动前用 nvidia-smi 核对设备 UUID、设备文件 minor number、Slurm 的 GRES 定义，填写配置文件。gpu_indices 的键是站点 Slurm 全局设备编号，值是对应 GPU UUID。显式选卡还需要为每张卡配置唯一的 Slurm GRES type，并在 gpu_bindings 维护 UUID 到 type 的映射。没有映射时，成员仍可请求 GPU 张数，由调度器选卡。同一 GRES 类型不能用于指定两张不同的卡。节点采样中出现的 UUID 均可保存为项目首选。尚未绑定的卡在创建和设置页标注「待绑定」；实际提交指定卡的作业时需要该卡存在且 GRES 映射唯一。显式指定 UUID 时，批处理脚本调用 `/usr/local/libexec/labcompute-slurm verify-allocation` 核对 root 生成的 `/run/labcompute-allocations/<SLURM_JOB_ID>.json`。作业号、运行账号、时间或唯一设备 UUID 不符或回执缺失，会在执行项目代码前结束此次启动并记录原因。CPU 作业和自动分配 GPU 的作业按调度器的正常分配启动。只保存设备序号的旧项目需要在项目设置确认一次首选。保持 PrologFlags=Alloc（或现场等价的分配时执行设置），在同一节点通过一次 GPU 作业核对分配回执。未验证的编号不要复制到配置。

Prolog 为受管项目作业在 /run/labcompute-allocations 写入实际已分配设备，Epilog 清理。门户只接受 root 控制、当前作业号及项目 UID 匹配的回执。CPU 和内存从 job_<id> 汇总 cgroup 的 cpu.stat 和 memory.current 读取。CPU 按两次 usage_usec 的增量计算等效核数。GPU 进程通过宿主机 PID 的 cgroup 归属项目。显存、整卡温度/功耗/利用率采自 nvidia-smi 或指定 DCGM Exporter 的 Prometheus 数据。设备分配回执与进程采样分别保留；读不到的数据为 null。MIG/驱动不提供的读数不会推算到项目头上。

### 为项目编辑器发布镜像类型索引

桌面客户端的 Python 补全由服务器上的 Node.js 24 和随版本固定的 Pyright 提供。启用某个 SIF 解释器后，管理员可在 Ubuntu 节点为该版本导出一次静态类型索引。例如，站点解释器 ID 为 `py312-cuda` 时运行：

```sh
cd /opt/labcompute
sudo ./venv/bin/python -m labcompute.type_index py312-cuda
```

命令在已登记的只读镜像内读取 Python 安装目录，将 `.py`、`.pyi` 和 `py.typed` 发布到 `/var/lib/labcompute/type-index`，不导入第三方包。索引记录解释器指纹、SIF 来源、文件标识和 SHA-256，原子发布后以只读方式供门户使用。镜像替换或配置指纹变化后，重新发布该版本的索引。编辑器同时读取当前项目的私有软件覆盖层。没有可匹配的基础索引时，编辑器说明分析范围。实机验收可在两个解释器使用不同 PyTorch 版本的项目里分别输入 `torch.` 核对候选成员。

门户配置变量如下：

| 变量 | 值或用途 |
|---|---|
| LABCOMPUTE_SLURM_ENABLED | 配置完毕后设为 1 |
| LABCOMPUTE_FS_HELPER | /usr/local/libexec/labcompute-fs |
| LABCOMPUTE_SLURM_HELPER | 默认 /usr/local/libexec/labcompute-slurm |
| LABCOMPUTE_MAX_CPUS / LABCOMPUTE_MAX_MEMORY_MB | 单作业上限，默认 64 核、262144 MiB |
| LABCOMPUTE_MAX_GPUS / LABCOMPUTE_MAX_MINUTES | 单作业上限，默认 1 张、1440 分钟 |
| LABCOMPUTE_MAX_ACTIVE_PER_USER | 默认 16，含排队中作业及 Jupyter |
| LABCOMPUTE_CGROUP_ROOT | 可选，默认 /sys/fs/cgroup；可定位到本机 slurmstepd.scope |
| LABCOMPUTE_PROMETHEUS_URL / LABCOMPUTE_DCGM_INSTANCE | 受信任的服务地址和其唯一 instance 标签 |
| LABCOMPUTE_PROMETHEUS_TOKEN_FILE | 可选，只读指标所用的受限凭据文件 |

GET /api/compute/history 按设备 UUID 返回最近 5 至 1440 分钟的测量值。查询限定一个 exporter，各字段保留抓取时间并在返回前降采样。设备上的多个项目不会重复累加整卡指标。Grafana、Prometheus 的服务与面板部署参考 deploy/monitoring。

实时与历史查询都读取 Prometheus 的原始 range vector。实时采样窗口是 45 秒，抓取周期应短于此窗口。适配器兼容 DCGM 旧版 MiB/百分数和新版 BYTES、RATIO、CELSIUS、WATTS 等带单位字段。两种名称同时发布时按同一指标最近一次有效抓取取值。配置一个唯一 exporter instance 后可通过该实例的 metrics 端点核对字段名。

## 3. 账号单点登录与 Jupyter

为门户、Hub 以及用户 notebook 分配 HTTPS 地址。Hub 使用独立站点和通配用户子域，配齐 DNS 与 TLS。这样 notebook 自定义 HTML 和 Python 扩展不会得到门户页面的浏览器同源权限。门户会话 cookie 使用 host-only、HttpOnly、Secure、SameSite=Lax。Hub 服务令牌、票据交换密钥通过服务凭据文件下发，至少 32 字节高熵，组和其他用户不能写入；勿提交其内容。Hub API 和门户的内部接口尽量只由可信主机访问。

Hub 中安装 JupyterHub 5.x 和 batchspawner 1.3.x，单用户镜像的 JupyterHub 和 batchspawner 应匹配 Hub 版本，并装入 JupyterLab、Python kernel。安装 root 所有的 labcompute_hub.py 到 Hub 环境的 Python 路径，把 jupyterhub_config.py 的站点设置与现有 Hub 配置合并。保留现场反向代理、TLS 配置、Hub 数据库和 cookie secret。

将 labcompute_ports.py 与 labcompute_hub.py 一同放到 Hub 的受信任 Python 路径。单机 Hub、反向代理、计算任务共享主机网络。Hub 端口回调仅接受当前启动凭据上报的一个端口。Slurm 开始运行和 Notebook 开始监听之间可能有一段间隔。这段时间门户显示启动中，Hub 会重复读取 `/proc/net/tcp` 和 `/proc/net/tcp6`，核实监听套接字属于目标项目 UID 后才注册路由。门户给启动和停止请求各留出 20 秒接收 Hub 回执。返回 HTTP 202 后，成员可在项目页继续查看状态，直至连接命令出现或资源释放。生产服务需保留其网络命名空间和这些只读视图。升级 batchspawner 时须核对此回调的注册与接口。

| 变量 | 使用方与用途 |
|---|---|
| LABCOMPUTE_PORTAL_URL | 门户与 Hub，用户浏览器可达的门户 HTTPS 根 |
| LABCOMPUTE_PORTAL_API_URL | Hub 到门户的受信任服务根，允许回环 HTTP |
| LABCOMPUTE_HUB_URL | 门户与 Hub，用户可达的 Hub HTTPS 根，可含路径前缀 |
| LABCOMPUTE_HUB_API_URL | 门户到 Hub 的 REST 根，形如 https://hub.example.org/hub/api |
| LABCOMPUTE_HUB_TOKEN_FILE | 门户与 Hub，Hub 对应门户服务角色的 API 令牌 |
| LABCOMPUTE_HUB_BRIDGE_KEY_FILE | 门户与 Hub，票据交换及读取已批准的启动请求 |

成员打开 JupyterLab 时，经门户登录（首次使用临时密码必须先修改），Hub 用一次性、60 秒有效的票据兑换身份。门户凭据不会提供给 notebook。外部 HTTPS 访问日志应脱敏或关闭 callback、ticket、exchange 路径上的查询字符串记录。Hub 仅按服务端已验证的项目、用户、启动请求及配额创建命名服务器。Spawner 向同一 Slurm broker 提交，按项目身份运行；每个工作负载的 single-user token 仅在 Slurm 作业环境中传递。可使用返回的账号/项目专属 PowerShell 命令打开真实会话。JupyterLab 请求 Slurm 以 `--time=0` 运行，空闲或关闭客户端后会话继续占用已分配的资源。站点的分区和 QOS 策略仍然适用。升级使用旧模板的 Hub 时，移除 `labcompute-idle-culler` 服务及其专用角色。普通批处理作业按申请时限运行。停用账号后门户撤销会话并要求 Hub 与 Slurm 确认释放，失败时账号保持停用并可重试回收。

## 4. Open OnDemand

Open OnDemand 的每用户 nginx/Passenger 进程使用登录映射后的 POSIX UID。附带的项目队列应用通过 Unix socket 的 SO_PEERCRED 获取真实 PUN 账号，由管理员控制的映射文件转换为 LabCompute 账号，统一检查已启用状态、首次改密和项目所有权。它可以提交 CPU/GPU 作业、查看队列并取消本人的任务，调用和门户完全相同的 Compute/Slurm 调度接口。提交不会绕开项目的独立运行身份。

1. 为 OOD 认证用户映射专用的低权限 PUN 系统账号（例如 ood_researcher）；加入 labcompute-ood-clients 组。PUN 账户本身不应属于 Slurm 记账 association，也不属于 labcompute-workers。Portal 的账号和 OOD 对应身份由站点管理员建立。
2. 把 ondemand/ood-users.example.json 按现场账号改为 /etc/labcompute/ood-users.json，root 所有，组和其他用户不可写。复制 ondemand/labcompute_queue 到 /var/www/ood/apps/sys/labcompute_queue；该目录、Python 源码与父目录由 root 持有。为 PUN 配置 LABCOMPUTE_OOD_ORIGIN，值为 OOD 的真实 HTTPS Origin。应用拒绝其他来源的浏览器写操作。
3. 安装 ondemand/labcompute-ood.socket 和 .service。调整服务用户、Python、工作目录及 EnvironmentFile，使其与门户使用相同的生产数据根、fs helper 和 Slurm 配置。通过 systemd 的 socket activation 启动 .socket，连接由门户服务 UID 处理。现有系统应用若要查看集群信息，可把 cluster.yml 中的 cluster 对准实际名称，按 OOD 官方方法安装到 /etc/ood/config/clusters.d/。
4. 在门户设置 LABCOMPUTE_ONDEMAND_LINK 指向 OOD 上此应用的 HTTPS URL。按站点的 OOD 应用权限规则，对此组仅开放所需的项目队列应用。限制默认 shell、文件、通用 Job Composer 和开发应用；用户不可通过普通 PUN 账号直接提交 Slurm 作业。单纯隐藏菜单不能替代 POSIX、Slurm 与应用权限控制。

## 5. 上机验收

- 建立两个成员和三个独立项目。记录 POSIX UID 与目录权限，从项目运行环境读取另一个项目应失败。普通成员不应能访问系统服务管理、认证令牌、Docker socket 或 broker 的特权上下文。
- 在同一成员的两个不同项目并行提交 CPU 密集与占用内存的 .py 作业，核对两条作业记录、不同的 cgroup、实际 CPU/内存以及取消/重开后的最终状态。对比 sacct 给出的作业归属和退出码。CPU 次数需间隔至少一个抓取周期。
- 对每张 A100 依次提交显式 GPU UUID 作业，核对 scontrol 的获配设备、Prolog 回执、容器可见设备 UUID、CUDA PID 与独立采样显存。在仍占卡的 Jupyter 空闲会话中确认分配与实测活动可以不同。GPU 数量不足时应进入 Slurm 的 PENDING，并有真实排队原因。
- 分别以实际门户服务 UID 和 Hub 服务 UID 验证 /proc 可见性。门户应能读取已知测试 CUDA PID 的 /proc/<pid>/cgroup 并对应到真实 Slurm job，Hub 应能从 /proc/net/tcp 或 /proc/net/tcp6 核对已启动 notebook 的监听 UID。若 hidepid、systemd ProtectProc 或命名空间限制影响可见性，先处理这两项只读归属检查，再对照另一账号确认仍无法读取项目、作业日志或凭据。
- 停止或隔离 exporter 验证陈旧读数成为未知；完成一次真实 Jupyter 登录、执行 notebook cell、断开后重新连接、手动停止，并从 OOD 提交和取消同一项目的作业。重启门户后已提交作业应恢复可见，停用或销户应先回收所有工作负载。
- Windows 单元测试含 Slurm/Hub 协议替身、真实的回环 HTTP Prometheus 请求、cgroup 样例及隔离权限验证。Linux 的额外测试读取运行中的 cgroup v2 计数器。通过这些测试不代表已经现场验证 A100、Slurm、Hub 或 OOD。

官方参考：[Slurm GRES](https://slurm.schedmd.com/gres.html)、[Slurm Prolog/Epilog](https://slurm.schedmd.com/prolog_epilog.html)、[Linux cgroup v2](https://docs.kernel.org/admin-guide/cgroup-v2.html)、[NVIDIA DCGM Exporter](https://docs.nvidia.com/datacenter/dcgm/latest/installation/install-dcgm-exporter.html)、[JupyterHub API](https://jupyterhub.readthedocs.io/en/stable/howto/rest.html)、[batchspawner](https://github.com/jupyterhub/batchspawner)、[Open OnDemand 安全和应用权限](https://osc.github.io/ood-documentation/latest/security.html)。

## 仅通过 SSH 使用单节点 Notebook

无 Slurm 的 Linux 测试节点可选择 SSH Notebook 运行方式。工作台通过 SSH 本地转发连接项目的私有 Unix 套接字。服务器需要 systemd 用户服务、cgroup v2 的 memory 和 pids 控制器、可用的非特权用户命名空间、libseccomp 和 bubblewrap。可在具有 python3-venv 的 Ubuntu 节点以服务用户执行 prepare-ssh-notebooks.sh，参数为专用运行环境的绝对路径。给服务配置 LABCOMPUTE_NOTEBOOK_UNIT 为门户自己的 systemd 用户单元名，LABCOMPUTE_NOTEBOOK_RUNTIME 为运维账号管理的绝对目录。该目录的 tools/usr/bin/bwrap 指向经验证的发行版程序，python/ 是包含 JupyterLab 4、ipykernel、jupyter-client 的专用 Python 虚拟环境。相同 Python 次版本的项目可使用该内核依赖；其他版本须在选定解释器或其项目依赖中提供兼容的 ipykernel。LABCOMPUTE_SHARED_PYTHONS 可用冒号分隔，列出额外的受管解释器绝对路径。

每个会话有独立的进程、挂载和网络命名空间。项目目录可写，共享解释器和依赖只读，临时目录随会话释放。GPU 模式映射选定的 NVIDIA 设备；节点上由其他工具启动的作业仍由其原调度器管理。SSH 会话的 CPU 数按逻辑 CPU 计。门户在当前可用 CPU 集合中选取最多 56 个物理核心上的 112 个逻辑 CPU，并让会话与子进程继承此绑定。主机只开放部分线程时，界面按实际可用数量显示。拓扑不可读时，物理核心数标为未知，逻辑 CPU 最多选取 56 个。Slurm 模式以站点的 CPU 申请上限与 112 的较小值为准，物理拓扑由调度节点决定。SSH 会话持续运行，关闭客户端后仍可重新连接同一会话。成员可手动停止并释放资源。门户服务停止时，systemd 连带回收会话。单节点模式面向已有私有 SSH 连接的工作台。套接字默认仅门户运行账号可访问，分发安装包不授予 SSH 登录权限。为不同 SSH 用户提供通道时，可在系统 tmpfiles.d 中定义 `d /run/labcompute-ide 2710 PORTAL_USER TUNNEL_GROUP -`，将占位符替换为服务账号和专用 SSH 转发组，再给门户设置 `LABCOMPUTE_NOTEBOOK_GROUP_SOCKET=1`。组成员只能按工作台给出的会话名连接，目录不可列举；Jupyter 另外验证项目令牌。SSH 用户使用各自的密钥和转发权限，门户运行账号的交互式凭据仅供运维使用。

采用 JupyterHub 的站点需要把本版 labcompute_hub.py 同步至 Hub 服务。项目用户领取的 IDE 凭据限定单个命名服务，最长有效一小时，停止和下次启动时都会清理。
