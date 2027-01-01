# Ubuntu 门户服务

## 在数据卷上提供个人空间

文件资源管理器按已挂载的文件系统提供空间。一个 RAID 卷下的多个物理盘共用同一份容量，每个卷配置一次。先核对 `findmnt --mountpoint /data` 的设备和挂载状态。确认 `/data/lab-drives` 不存在后，使用 `sudo install -d -o labcompute -g labcompute -m 0700 /data/lab-drives` 新建专用目录。账号和路径应与实际部署一致，目录不得覆盖已有项目、个人 Jupyter 目录或其他卷的受管目录。

在门户的 EnvironmentFile 加入以下一行。多卷可在同一 JSON 数组追加不同的 id 和路径。设置后重启门户。

```ini
LABCOMPUTE_DRIVES_JSON='[{"id":"data","name":"数据盘 1","mount":"/data","root":"/data/lab-drives"}]'
```

门户为每个账号首次打开的盘创建独立目录。界面显示整盘可用容量，所有成员共用剩余空间，当前没有个人硬配额。卷掉线、只读或目录权限不符时停止提供该盘，避免写到系统盘。原项目和 Jupyter 文件保持原位。群主的主机目录浏览也不列出这些受管目录。

新启动的 SSH 项目 Jupyter 和项目终端将该账号的目录挂载在 `/drives/data`。外部 JupyterHub、独立 Jupyter 和 Slurm 不自动挂载。移除配置会隐藏入口并阻止通过门户继续访问，已启动的会话需结束后才会释放挂载。删除账号不会删除磁盘文件，重建同名账号会获得独立的新空间。

## 安装与配置

部署对象是已维护的 Ubuntu Server 和现有网络。以下步骤在获准的目标机上由宿主机运维人员执行。对外域名示例是 `portal.example.org`，DNS、证书和反向代理需要按现场配置。

新节点可从已核对的干净 Git checkout 运行 `bash deploy/portal/install.sh --check` 检查目录、账号和基础工具。确认首次安装后运行 `sudo bash deploy/portal/install.sh --apply https://你的门户域名 群主账号名`。脚本在独立 venv 获取 Python 依赖，创建本节所述服务身份、文件 helper 和 unit，交互设置密码，并检查环回健康端点。已有安装、冲突账号或已有配置会提示使用下面的逐步部署。Slurm、CUDA 驱动、JupyterHub、DNS 和代理由现场运维按各自配置接入。

1. 安装 Python 3.10 或更新版本及 venv。建立仅供服务使用的系统账号 `labcompute`，将代码放在 root 管理的 `/opt/labcompute`，创建 venv 并在其中安装根目录的 `requirements.txt`。让代码与 venv 对服务账号只读。建立该服务账号拥有的 `/data/labcompute`。新装脚本在数据盘建立专用数据树 `/data/labcompute`，并创建根用户维护的 `/data/users` 入口，指向其中的 `users` 目录；现有 `/data/users` 会触发冲突检查。手动部署可将 `LABCOMPUTE_ACCOUNT_PATH` 设为指向同一目录的绝对路径；设置为空时页面显示存储的真实路径。将实际数据根的绝对路径写入 root 管理的 `/etc/labcompute/filesystem-root`，并同步 `LABCOMPUTE_ROOT` 和调度器 `data_root`。使用早期版本的节点沿用自己的根目录、数据和环境配置。服务端项目账户及文件 ACL 配置见 [项目隔离](../core/README.md)。
2. 将 `portal.env.example` 作为 `/etc/labcompute/portal.env` 的起点。设置正式 HTTPS origin、文件 helper 和已部署服务的实际地址。适配器密钥存入受权限保护的文件，环境配置仅保存路径。将 `/etc/labcompute` 设为 `root:labcompute`、模式 `0751`，以便项目身份读取 `root:root 0644` 的 `compute-runtime.json`。`portal.env` 使用 `0640`，独立的 `credentials` 目录限制为 `0750`，其中文件仅向所需的服务账号开放。运维人员在 systemd 环境相同的设置下以服务账号运行 `/opt/labcompute/venv/bin/python -m labcompute --data /data/labcompute owner <账号>`，交互输入首位群主的密码。
3. 安装同目录的 systemd unit，重新加载 systemd 后启动门户。它绑定到 `127.0.0.1:18747`。将现有 HTTPS 反向代理连接到这个环回地址，或参考 `Caddyfile.example`。门户依靠配置的公开 origin 验证浏览器写请求，在正式模式使用 Secure 的 HttpOnly 会话 cookie。不要将开发模式发布到公网。
4. 配置指定 systemd 服务时，使用 root 管理的 polkit 规则，API 和规则都按服务名及操作授权。关机和重启为单独的可选能力，需设置 `LABCOMPUTE_ALLOW_POWER=1` 并在宿主机明确授予服务账号适当的 logind/systemd 权限。关机与重启仅对群主开放。页面要求重新输入主机名，服务器校验当前账号并记录请求。初次联调先验证服务状态查询，不在运行研究任务的机器上做电源测试。
5. Portainer 使用受限服务凭据，通过固定 endpoint 管理带 `org.labcompute.managed=1`、`org.labcompute.role=platform` 双标签的平台容器。可选模板 JSON 格式为 `{"metrics":{"image":"registry/image@sha256:<64位摘要>","command":["/app/server"],"memory_bytes":536870912,"cpu_limit":1}}`。填入真实镜像摘要并预先将镜像载入 endpoint。模板创建的容器使用只读根、无宿主目录挂载、无特权或外网。服务器管理页列出受管镜像及其关联的容器或模板。打开详情可核对镜像 ID、平台、大小和创建时间；容器详情区分指定的 GPU UUID、自动选择的数量和设备可见性。成员计算容器由 Slurm 队列分配。
6. 有 NVIDIA 节点时安装 [监控配置](../monitoring/README.md) 和 [计算适配器](../compute/)。Cockpit 管理链接适合已按对应 OS 权限配置的运维账号。门户管理员的操作由服务端白名单控制。

## 可选的主机目录浏览

Linux 门户默认不展示主机目录。需要从文件资源管理器浏览 `/` 时，在服务环境中设置 `LABCOMPUTE_SYSTEM_FILES=1` 并重启门户。启用后，仅通过群主身份和个人工作区归属检查的账号可以浏览门户进程有权列出的目录，其他管理员和成员仍使用自己的项目目录。转让群主后，原有个人工作区绑定继续生效。

该功能列出文件名、类型、权限、大小及修改时间，包含隐藏项，不提供主机文件内容、下载或写操作。服务端逐层打开目录，不跟随任意符号链接。已校验的 `LABCOMPUTE_ACCOUNT_PATH` 别名映射到实际用户目录。门户数据树内只允许进入本账号目录和共享软件库，私有状态和其他成员的项目均受保护。项目与个人 Jupyter 的编辑、上传、重命名和删除沿用各自的文件接口及权限。

## 软件环境

安装包可以从 HTTPS 直链或本地文件导入。服务验证格式、版本和目标权限；私有包保存在该项目范围，公共包可供所有项目引用。项目选择软件包时会解析完整的选定版本集合。相同公共组合复用一个只读目录，含私有包的组合放在该项目的专用目录。构建成功后才切换当前环境，运行中的工作负载继续使用启动时选定的目录。

正式构建需要预置 rootless Podman 及按摘要锁定的本地镜像。站点可用 `LABCOMPUTE_BUILD_IMAGE` 设置默认构建镜像，也可给项目提供使用独立镜像的 [Python 版本选项](../compute/README.md#为项目提供多个-python-版本)。镜像 Python 版本、ABI、GPU 用户态库须与 Slurm 的运行镜像匹配，应包含 pip 和允许的源码构建工具。服务账号需要可用的 rootless 用户命名空间和对应的运行时目录。构建容器离线运行，读取相应软件库中已经导入的 wheels。PyTorch 的 CUDA 变体及其依赖应按目标 GPU 驱动和 Python 版本预先导入。源码包构建依赖也需要在镜像或软件库中提供。缺依赖时页面保留原归档并显示失败原因，可补库后重新选用。Windows 本地模式使用 pip 22.2 或更新版本解析兼容的 wheel，解包到独立的开发数据目录。

### 验证构建账号

随附 unit 将构建账号的 HOME 设为 `/var/lib/labcompute-worker`、镜像数据放在 `/var/lib/labcompute-worker/data`，并建立 `/run/labcompute-worker` 作为运行目录。项目备份使用单独的 `/data/labcompute`。为 `labcompute` 分配不与现有映射重叠的 subordinate UID/GID 范围，核对 `newuidmap`、`newgidmap` 和主机 cgroup v2；unit 的 `Delegate=yes` 允许向构建容器施加资源限制。在服务启动后，用实际服务身份和相同环境检查 Podman，并确认已预载配置中锁定摘要的镜像。

```sh
sudo -u labcompute env HOME=/var/lib/labcompute-worker \
  XDG_DATA_HOME=/var/lib/labcompute-worker/data XDG_RUNTIME_DIR=/run/labcompute-worker \
  podman info --format '{{.Host.Security.Rootless}} {{.Host.CgroupsVersion}} {{.Store.GraphRoot}}'
```

安装验收应看到 rootless 为 true、cgroup 为 v2、GraphRoot 位于项目数据根之外。使用一份已知的小型 wheel 验证发布，再让普通成员在自己的 CPU 作业中导入它。实际 CUDA/PyTorch 版本按节点镜像检查。

单次环境构建默认按磁盘和缓存剩余空间分配。Podman 离线构建还按宿主机可用内存分配临时文件系统。清除 `LABCOMPUTE_ENV_BUILD_BYTES` 或设为 `0` 即可取消旧部署的单次字节限额，正整数可设置独立限额。共享和私有环境合计的缓存预算由 `LABCOMPUTE_ENV_CACHE_BYTES` 控制（默认 40 GiB），每次构建的文件与目录数由 `LABCOMPUTE_ENV_MAX_ENTRIES` 控制（默认 150000 项）。[Podman 环境信息](https://docs.podman.io/en/latest/markdown/podman-info.1.html) · [Podman 容器运行参数](https://docs.podman.io/en/latest/markdown/podman-run.1.html)

## 运维检查

验证域名下登录、会话注销、停用后拒绝访问；用两个不同项目 UID 检查各自项目及公共环境的文件权限；停掉一个采集器、重启门户并检查页面说明与已有任务。备份覆盖数据库和项目内容，包含用户私有数据和凭据验证信息，使用受控离线存储。后端适配器不可用时 API 返回明确状态，便于逐项接入。


### 为成员签发长期连接文件

使用 Windows 工作台的「导入实验室连接文件…」打开群主发放的 `.labconnect`。成员随后用各自的平台账号登录。增删成员、停用账号、修改密码均在服务器生效。桌面端记住原文件位置以便重连，受限 SSH 身份在内存中使用。

在 Ubuntu 上以工作台的 SSH 转接账号运行以下命令，将 `LAB_SSH_HOST` 换成成员实际可达的 SSH 主机名。系统 Python 需要 `cryptography`。自定义 SSH 或工作台端口可分别传入 `--ssh-port` 与 `--portal-port`。

```sh
install -d -m 0700 ~/.ssh/labcompute-connect
install -m 0700 deploy/portal/labcompute-connect.py ~/.ssh/labcompute-connect/relay.py
/usr/bin/python3 -I ~/.ssh/labcompute-connect/relay.py --host LAB_SSH_HOST --output ~/.ssh/labcompute-connect/workspace.labconnect
```

签发器向 `authorized_keys` 追加独立公钥并绑定固定命令。每次转接只能打开本工作台或规定目录中的 Notebook 会话，Notebook 继续校验会话令牌。由同一个 Unix 身份运行门户时，群主可以在「服务器管理 → 主机」下载这份文件。群主负责在实验室内分发文件。撤销整份邀请时，删除签发器打印的标签所对应的公钥条目并终止该邀请已建立的 SSH 会话。

工作台路由许可由站点密钥使用 AES-GCM 加密并验证。建立 SSH 所需的入口及主机公钥可从文件中还原。持有文件的人可以到达登录页。文件中的转接凭据具有访问该入口的能力，请按实验室访问资料保管。各站点单独签发，公开发行包只包含程序。

### 软件库和计算环境维护

「软件包 → 公共库命令行安装」支持同时导入多个具名 PyPI 包及其兼容 wheel 依赖，例如 `pip3 install torch torchvision`。可用 `==` 固定版本，解析依据是服务端 Python。公共库按发行包和构建管理，成员在项目环境中选用。管理员可删除未被引用的版本。工作台回收中断传输的临时文件、构建暂存目录，以及闲置超过七天且归档仍齐全的未引用环境缓存。

门户服务可设置 `LABCOMPUTE_DOWNLOAD_PROXY=http://127.0.0.1:17890`，端口应从服务器可达。重启门户后，包索引、元数据、安装包、URL 导入及项目内置 PyPI 转发均通过此 HTTP CONNECT 代理。代理可按 `pypi.org` 和 `files.pythonhosted.org` 域名分流。其他下载域名经公网地址校验后通过同一代理连接已核验的 IP，并按原域名验证 TLS 证书。代理离线时请求报错，已配置代理的实例不会自动回退直连。

项目创建和项目设置可选择标准目录 `/usr/local/cuda-M.m` 中的 CUDA Toolkit。SSH 项目会话与 Slurm 作业在启动时使用所选 Toolkit 的只读挂载。服务器管理页的 NVIDIA 驱动选择记录维护意向，驱动的实际安装和主机重启由维护人员在维护窗口进行。



### 现有 SSH 账号的一次性主机电源授权

当门户作为 systemd 用户服务运行时，在服务器上通过 `sudo sh deploy/portal/enable-owner-power.sh UNIX_ACCOUNT PORTAL_UNIT ABSOLUTE_STATE_SQLITE3_PATH` 安装电源代理。三个参数分别是运行门户的 Unix 账号、实际运行的用户服务单元名以及门户的状态数据库绝对路径。安装完成后 `labcompute-owner-power.socket` 随系统启动。代理检查调用进程的 Unix 身份和门户服务的 MainPID，只接受状态探测、关机和重启三种请求。

默认使用**首次授权时的群主平台密码**确认电源操作，无需再次输入 Linux sudo 密码。系统仅保留独立的密码校验值。后续修改平台登录密码不会自动修改电源确认密码。需要轮换时，管理员在维护窗口将 `/etc/labcompute-owner-power/owner.json` 移到 root 私有的备份位置，再执行同一安装命令。撤销主机授权可执行 `sudo systemctl disable --now labcompute-owner-power.socket`。

### 关机只需确认

更新门户、电源代理和使用的客户端后，主机管理员可在上述代理已安装的机器上执行 `sudo install -o root -g root -m 0600 /dev/null /etc/labcompute-owner-power/confirm-only-poweroff`。刷新电源页后，已登录的群主可核对主机和任务，点击「确认关机」。任何能使用该群主会话的人都能提交关机请求。此选项不改变重启、BMC 或其他角色的权限。

代理仅接受指定用户及门户主进程的请求。门户在接到关机请求时校验群主会话、当前主机名和明确确认，代理再次检查主机策略。撤销时用 `sudo unlink /etc/labcompute-owner-power/confirm-only-poweroff` 移除此标记。刷新页面后恢复密码确认，原密码校验值始终保留。
