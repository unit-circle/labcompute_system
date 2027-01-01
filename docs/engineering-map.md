# LabCompute 工程入口与验证

从仓库根目录执行命令。启动前按 [README](../README.md) 检查已有环境，核对数据目录和是否启用了外部适配器。验证记录需注明对应提交和未提交改动范围。工作树、安装包与运行中的节点可能处于不同版本。

## 选对入口

| 目标 | 从哪里查 | 怎样验证 |
| --- | --- | --- |
| 交互演示 | `preview.ps1` → `labcompute/preview.py` → `index.html` → `app.js` | `python -m labcompute.preview` 在 `127.0.0.1:18746` 提供静态演示。仅用于界面检查。 |
| 门户与 API | `labcompute/__main__.py` → `labcompute/server.py` 的 `create_app` → `live.html` → `live.js` | 在独立开发环境中将 `$labData` 指向仓库外的空目录，使用 `python -m labcompute --data $labData serve --local-setup`。默认地址为 `127.0.0.1:18747`。先检查 `/api/health` 返回的模式，再验证实际受影响的接口。 |
| Windows 工作台 | `desktop/windows/Desktop.cs`、`desktop/windows/SshWorkspace.cs` 与 `desktop/windows/package-frontend.py` | 对照[桌面说明](../desktop/README.md)核对客户端加载的资源。修改打包内容时检查 `desktop/package-server.py` 的 `SECTIONS`、`labcompute/web_assets.py` 与两个打包器的 `inputs()`。 |

启动门户会初始化存储并回收暂存资源。不要把现用工作台的数据目录传给测试实例。正式服务、备份及恢复分别参见[门户部署](../deploy/portal/README.md)与[备份说明](../deploy/core/backup.md)。

## 按行为定位代码

下表路径相对仓库根目录。Python 服务模块位于 `labcompute/`，回归文件位于 `tests/`。

| 改动 | 需要共同核对的行为 | 相关回归 |
| --- | --- | --- |
| 项目和文件 | `live-project.js`、`live-editor.js` 经 `core_api.py` 访问 `core.py`。按当前会话与项目 UUID 校验归属，保存、删除时核对版本，冲突时保留草稿。 | `test_core.py`、`browser-editor-recovery.cjs` |
| 软件包和环境 | `assets_api.py`、`assets.py`、`downloads.py`、`environments.py` 和 `runtimes.py`。核对来源、解释器、归档可见范围，以及中断后项目原有环境是否可用。 | `test_downloads.py`、`test_environments.py`、`test_runtimes.py` |
| 训练与仪表盘 | 从 `live-compute.js` 追到 `compute_api.py`、`compute_service.py` 与 `compute_metrics.py`。区分设备请求、调度分配和测量结果。无采样时保留未知状态。 | `test_compute.py`、`browser-resources.cjs` |
| Notebook | `compute_api.py` 的 `start_jupyter` 根据 `s.notebooks.available` 分流。SSH 路径检查 `ssh_notebooks.py`、`notebook_cpu.py` 和 `memory_policy.py`。调度路径检查 `compute_service.py` 和 `compute_backends.py` 中的 Hub 与 Slurm。 | `test_notebook_cpu.py`、`test_memory_policy.py`、`test_compute_hub_readiness.py` |
| 主机操作 | `ops.py` 对重启和关机校验群主身份及主机名。`poweroff_confirm_only` 仅针对系统关机，电源代理会在执行时复核主机策略。桌面系统关机由 `desktop/windows/SystemShutdown.cs` 调用同一接口，BMC 快捷开关机走 `ChassisPower.cs` 的独立路径。 | `test_ops.py`、`test_power_broker.py`、`browser-power-confirmation.cjs`、`DesktopSystemShutdownTest.cs`、`DesktopChassisVaultTest.cs`、`DesktopChassisPowerTest.cs`。先核对替身或测试环境，真实开关机需单独授权。 |

## 选择验证层次

例如只检查 Notebook 内存策略时，可在已具备依赖的环境运行以下定向测试。

```powershell
python -B -m unittest discover -s tests -p "test_memory_policy.py" -v
```

浏览器回归按[浏览器测试说明](../tests/browser.md)选择脚本并核对哪些接口使用了受控响应。涉及 Linux 身份隔离、实际 GPU 归属或节点调度时，在获准的测试节点按[实机验收](verification.md)比对原始计数。记录日期、版本、运行环境、命令、观测结果和局限。将影响权限或调度语义的决定及理由写入[设计文档](design.md)。
