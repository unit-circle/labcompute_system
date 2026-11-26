# Ubuntu 项目文件与运行身份

正式服务使用专用账号 `labcompute`。HTTP 服务以这个非特权身份运行。每个项目拥有固定 UUID、独立的无登录系统账号和同名私有组，账号名为 `lc` 加 UUID 的前 24 个十六进制字符。Slurm、Jupyter 和容器适配器必须将作业放到该项目身份或等效的隔离容器中。此 helper 负责身份与目录，作业调度由计算适配器完成。

| 位置 | 所有权与访问 |
| --- | --- |
| `/data/labcompute/private` | 服务账号，0700，存放数据库、会话验证信息和待回收目录 |
| `/data/labcompute/users/<账号>` | 服务账号，0711，系统账号通过已知路径进入自己的项目 |
| `/data/labcompute/users/<账号>/<项目 UUID>` | 服务账号与项目私有组，2770，项目进程可读写 |
| `/data/labcompute/runtime-libs/shared` | 服务账号维护，发布内容供项目只读使用 |
| `/data/labcompute/runtime-libs/<项目 UUID>` | 服务账号与项目组，2750，项目可以读取已发布依赖 |

新装时成员通过 `/data/users/<账号>/` 访问同一个工作目录，该入口位于服务数据树外，由 root 维护。网页使用已验证的入口显示路径，作业、文件操作和备份使用同一真实目录。主机已有账号路径时，先核对所属服务与权限，再按当前布局配置；早期部署可继续使用 `/var/lib/labcompute`。

配置步骤由 Ubuntu 运维人员执行。主机需提供 `sudo`、`useradd`、`userdel` 和 `/usr/bin/setfacl`；数据文件系统需支持 POSIX ACL 和硬链接。安装 helper 时使用发行包中的文件，复制到 root 所有的固定路径：

```sh
sudo install -d -o root -g root -m 0755 /usr/local/libexec
sudo install -o root -g root -m 0755 deploy/core/labcompute-fs /usr/local/libexec/labcompute-fs
sudo visudo -f /etc/sudoers.d/labcompute-fs
```

sudoers 中只授予这一个可执行文件：

```text
labcompute ALL=(root) NOPASSWD: /usr/local/libexec/labcompute-fs
```

设置 API 服务的 `LABCOMPUTE_FS_HELPER=/usr/local/libexec/labcompute-fs`。如果数据根目录不同，请让 API 的数据根配置和 `/etc/labcompute/filesystem-root` 的绝对路径完全相同。此文件与其父目录由 root 所有，禁止组或其他用户写入。存储根目录归 API 服务账号所有，存储根的上层目录也要允许指定运行身份穿行。服务管理器需要允许这一小段受控 sudo 调用；启用 `NoNewPrivileges=yes` 会阻止 sudo 提权。服务主程序不得获得通用 root 权限。

创建项目时先预留项目 ID，再配置运行身份与目录 ACL。配置失败的项目不会对外显示为可运行，修复环境后以相同项目名称重试即可。项目进程应使用 `umask 0007`。项目间的读写隔离依赖不同 UID/GID，以及调度器以正确的运行身份启动作业。API 对成员目录逐次鉴权，在 Linux 通过目录文件描述符和 `O_NOFOLLOW` 读取普通文件，拒绝符号链接、硬链接和设备文件。

销户会先停用账号、撤销会话、回收作业，然后释放项目运行身份并删除该成员的项目及私有依赖。回收失败时账号保持停用，可由有权限的管理员修复后重试。helper 仅清理校验过的项目目录，遇到挂载点会停止并返回错误。

上线时用两个不同项目账号验证各自能读写自己的目录、不能读取另一个项目、不能修改共享库。再验证 Slurm 和 Jupyter 实际进程 UID/GID、停用后的作业回收以及销户重试。没有配置 helper 的本地模式仅适用于功能验证，项目对象的 `runtime_user` 为 null。

配置了 `/etc/labcompute/compute-runtime.json` 时，helper 同步调用受控的 `/usr/local/libexec/labcompute-project-slurm` 建立或释放 Slurm 项目身份，失败会保留可重试状态。备份和恢复见 [停机运维说明](backup.md)。

新建成员收到临时密码后，首次登录必须改成自己的密码。更改后之前的所有网页会话均会失效。既有数据库升级时保留已在使用账号的密码；若历史初始凭据仍与管理员共知，应由成员在首次使用新版时更改。

## 一次性 Ubuntu 环境验收

`tests/ubuntu_project_ids.py` 用真实 Unix 用户验证项目隔离。仅在可丢弃的 Ubuntu 容器或 GitHub 托管 Ubuntu runner 运行，需有 `sudo`、`useradd`、`visudo`、`setfacl` 和系统数学库 `libm.so.6`。运行解释器及 `requirements.txt` 中的 Python 依赖须可被测试用户读取。容器的文件系统须支持 ACL，且允许切换 UID。下面的命令会在该临时实例创建测试账号及专用 sudoers 条目，并在结束时清理。检测到已有 LabCompute 部署时会拒绝启动。

```sh
sudo env LABCOMPUTE_DISPOSABLE_UID_SMOKE=create-and-remove-test-system-users \
  PYTHONDONTWRITEBYTECODE=1 /opt/labcompute-venv/bin/python tests/ubuntu_project_ids.py
```

GitHub 托管 runner 直接运行时还应通过 sudo 保留平台原有的 `GITHUB_ACTIONS` 和 `RUNNER_ENVIRONMENT`。脚本让两个项目进程分别读取网页编辑器创建的多级目录和输入文件，并由服务读回作业写出的结果。它还通过正式发布权限函数准备一份项目私有的原生库，再让自己的项目进程实际载入库并计算 `cos(0)`，同时检查对方项目无法读取、自己的项目无法写入该库。最后检查共享库只读、含特殊权限和符号链接的项目能被回收、旁边的文件完整。GPU 驱动、Slurm 和真实机房存储需要另在目标硬件验收。
