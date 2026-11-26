# 停机备份与恢复

以下命令以新装默认数据根 `/data/labcompute` 为例，已有节点使用自身的 `LABCOMPUTE_ROOT`。本工具备份 LabCompute 数据根目录，涵盖项目文件、账号数据库、已上传的软件包与图片、环境文件和作业登记。恢复整台服务器时还需另行备份 Slurm 与 JupyterHub 的数据库、反向代理配置和运维凭据。计算配置中 `spool` 指向的目录（例如 `/var/spool/labcompute-jobs`）存放作业输出和提交回执，也要在相同停机窗口保存，恢复时保留目录所有者、权限和组。备份文件含成员资料和密码验证数据，应保存在受控的备份卷中。

## 备份

1. 暂停提交新任务。启用了 Open OnDemand 时先停 `labcompute-ood.socket`，再停 `labcompute-ood.service`。在 LabCompute、Slurm、JupyterHub 和容器运行时核对在途任务与会话，等待作业完成或经使用者同意停止。停止 API 服务。确认外部 SSH、编辑器、同步工具也已退出项目目录。
2. 在源服务器使用能够读取全部项目文件和 ACL 的运维账号执行。交互式安装的 Python 可按现场解释器替换。目标文件必须尚未存在，且位于数据根之外。

```sh
python -m labcompute.backup create \
  --root /data/labcompute \
  --archive /mnt/backup/labcompute-20261127.tar \
  --writers-stopped
```

工具获取进程锁，以流式方式保存文件、哈希和权限，最后再次核对目录树。终端输出整个 TAR 的 SHA-256，请把它与备份记录放在另一个受控位置。采集过程中发现写入、跨项目链接、挂起的临时文件或不支持的特殊文件时，修复对应问题后重试。Linux 上门户和 OOD 队列服务均持有数据根目录的共享锁，备份与恢复需要独占访问。`--writers-stopped` 还要求运维人员核对 Slurm 作业、SSH 和外部工具均已停止写入。

## 恢复

1. 保持 API 和项目作业停止。为恢复准备一个**已存在且为空**的绝对目录。Ubuntu 上先准备与备份相同的服务账号、项目账号和 UID/GID 映射；原服务器之外恢复时应同时恢复运维保管的用户/组映射和 Slurm 关联。备份会验证 Linux 的身份映射并恢复文件的数值 UID/GID、模式和 POSIX ACL。Windows 开发工作区支持数据与 SQLite 的同平台恢复。
2. 使用从独立备份记录取得的校验值，留足与解包后数据量相当的临时磁盘空间。示例中的 `$ARCHIVE_SHA256` 由运维人员设置：

```sh
python -m labcompute.backup restore \
  --root /data/labcompute-restored \
  --archive /mnt/backup/labcompute-20261127.tar \
  --sha256 "$ARCHIVE_SHA256" \
  --writers-stopped
```

恢复先在同一文件系统的临时目录校验所有条目和文件摘要，再检查 SQLite 完整性、清除旧网页登录会话并启用恢复目录。跨目录路径、指向其他项目的链接、重复成员和无检查清单的归档均会被拒绝。已经有内容的目标目录会保留原样。

3. 在隔离环境用恢复目录启动门户，验证重新登录后成员能够打开自己的项目、读回文件、载入已选择的私有或公共软件库。在其他目录测试恢复时，令 `LABCOMPUTE_ACCOUNT_PATH` 为空或指向该副本的 users 目录。正式切换时，把数据恢复到原部署的绝对路径，核对 `/data/users` 入口指向已恢复的 users 目录，确保门户、文件 helper 和计算运行时的 `data_root` 一致。历史作业记录保存提交时的绝对目录和环境路径。核对 Slurm 与 Jupyter 的真实状态和已保存的作业日志，再启动 OOD socket 并用新作业验证调度与 GPU/CPU 归属。
