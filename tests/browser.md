# 浏览器冒烟测试

从仓库根目录运行 `node tests/browser-smoke.cjs`。使用 Node.js 18 或更新版本、可运行本项目的 Python 环境，以及本机已有的 Playwright 和 Chromium。

脚本启动独立的回环 API 服务，使用系统分配的临时端口、全新的数据目录、内存中随机生成的测试密码和两个隔离的浏览器会话。测试覆盖首位群主创建、成员首次更换密码、创建项目时选择本机实际 Python 或已配置的命名版本、刷新环境页核对解释器、全屏编辑保存和刷新、移动端导航，以及跨账号读取文件被拒绝。结束时关闭测试服务并清理创建的临时数据目录。

资源页回归另运行 `node tests/browser-resources.cjs`。它通过正式登录表单建立会话，为同一个账号创建两个真实项目，只对浏览器的 `GET /api/compute` 返回指定采样。测试核对纯 CPU 项目、GPU 申请与实际分配、项目进程与外部进程显存、零值与未知读数，以及没有设备或作业时的页面。它还切换中英文，等待一次正常的定时采样，核对手动刷新和定时更新后的展开状态与键盘焦点。该用例验证监控数据在网页上的呈现，节点实测另见 [计算部署与验收](../deploy/compute/README.md)。

项目设备首选的浏览器测试是 `node tests/browser-device-preferences.cjs`。它覆盖设备编号互换、缺少编号或绑定、旧项目设置，以及训练和 Jupyter 提交表单。测试使用受控 GPU 快照，真实节点的回执验收步骤见 [实机验收](../docs/verification.md)。

文件交互另有两组正式页面测试。运行 `node tests/browser-editor-recovery.cjs` 验证编辑器冲突中的另存与重载、Windows 换行、上传后切换页面和会话过期时草稿的保留。运行 `node tests/browser-previews.cjs` 验证整页图片、日志开头与末尾、模型文件原件下载、确认删除和手机宽度布局。

运行 `node tests/browser-ownership.cjs` 验证群主交接、旧会话失效和成员可见的操作。运行 `node tests/browser-updates.cjs` 验证应用更新页的中英文界面、进度和异常提示。这组浏览器测试模拟桌面端消息，不会下载安装包。Windows 下还可以运行 `./tests/native-desktop-editor.ps1 -Installer <安装包路径>`，从安装包提取客户端，使用隔离的 WebView2 用户目录验证版本读取、账号隔离和编辑器交互。

在 Windows 上运行 `./tests/desktop-update.ps1` 检查版本判断、下载校验、取消、启动交接与安装回滚。已有两份可信的本地安装包时，可加 `-PreviousInstaller <旧安装包路径> -InstallerPath <新安装包路径>`，用临时目录验证实际安装包之间的升级和快捷方式切换。可选的 `-CheckOfficialFeed` 会访问 GitHub 读取稳定版元数据。测试不会更改当前用户的工作台安装。

运行 `node tests/browser-typography.cjs` 验证界面字体切换、旧外观设置兼容、刷新后保留选择、键盘操作和窄屏排版。

如果 Playwright 或浏览器使用外部安装路径，可以在当前 PowerShell 会话中指定：

```powershell
$env:LABCOMPUTE_PLAYWRIGHT = 'D:\tools\node_modules\playwright'
$env:LABCOMPUTE_BROWSER_EXECUTABLE = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
node tests/browser-smoke.cjs
```

可选的 `LABCOMPUTE_TEST_PYTHON` 指定 Python 可执行文件，`LABCOMPUTE_TEST_TMP` 指定已存在的测试临时父目录。测试成功返回 0，失败返回非零状态码。
