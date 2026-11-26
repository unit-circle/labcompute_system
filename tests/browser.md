# 浏览器冒烟测试

从仓库根目录运行 `node tests/browser-smoke.cjs`。使用 Node.js 18 或更新版本、可运行本项目的 Python 环境，以及本机已有的 Playwright 和 Chromium。

脚本启动独立的回环 API 服务，使用系统分配的临时端口、全新的数据目录、内存中随机生成的测试密码和两个隔离的浏览器会话。测试覆盖首位群主创建、成员首次更换密码、创建项目、全屏编辑保存和刷新、移动端导航，以及跨账号读取文件被拒绝。结束时关闭测试服务并清理创建的临时数据目录。

如果 Playwright 或浏览器使用外部安装路径，可以在当前 PowerShell 会话中指定：

```powershell
$env:LABCOMPUTE_PLAYWRIGHT = 'D:\tools\node_modules\playwright'
$env:LABCOMPUTE_BROWSER_EXECUTABLE = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
node tests/browser-smoke.cjs
```

可选的 `LABCOMPUTE_TEST_PYTHON` 指定 Python 可执行文件，`LABCOMPUTE_TEST_TMP` 指定已存在的测试临时父目录。测试成功返回 0，失败返回非零状态码。
