import {opsMessages} from './ops-preview.js';
import {prefs} from './appearance.js';

// Chinese is the source language of the interface. User content is explicitly marked translate="no".
const messages = {
  "我的工作区": "My workspace",
  "我的项目": "My projects",
  "GPU 资源": "GPU resources",
  "软件包": "Packages",
  "账号管理": "Accounts",
  "节点概览": "Node overview",
  "项目": "Project",
  "工作空间": "Workspace",
  "实验室管理": "Administration",
  "查看节点概览": "View node overview",
  "模拟节点在线": "Demo node online",
  "打开导航": "Open navigation",
  "收起导航": "Close navigation",
  "工作台": "Workbench",
  "搜索": "Search",
  "本地演示": "Local demo",
  "还没有项目": "No projects yet",
  "创建第一个项目，选择软件环境和 GPU。": "Create a project to choose an environment and GPU.",
  "创建项目": "Create project",
  "运行中": "Running",
  "就绪": "Ready",
  "卡片视图": "Card view",
  "列表视图": "List view",
  "使用中": "In use",
  "空闲": "Available",
  "继续工作": "Resume work",
  "打开项目": "Open project",
  "项目空间": "Project workspace",
  "创建第一个项目": "Create your first project",
  "GPU 状态": "GPU status",
  "查看 GPU 资源": "View GPU resources",
  "搜索我的项目": "Search my projects",
  "没有匹配的项目": "No matching projects",
  "浪潮 NF5468M6 · NVIDIA A100 PCIe · 容量和负载均为演示数据": "Inspur NF5468M6 · NVIDIA A100 PCIe · Demo capacity and load",
  "计算利用率": "Compute utilization",
  "使用账号": "In use by",
  "没有匹配的软件包": "No matching packages",
  "选择公共库中的版本，或向自己的项目添加依赖。": "Choose a shared version or add a dependency to your project.",
  "搜索包名或分类": "Search packages or categories",
  "56 核 / 112 线程": "56 cores / 112 threads",
  "物理内存": "Memory",
  "已用 186 GB": "186 GB used",
  "存储": "Storage",
  "已用 3.8 TiB": "3.8 TiB used",
  "浪潮 NF5468M6 · Ubuntu Server 22.04.5 LTS · 负载为模拟采样": "Inspur NF5468M6 · Ubuntu Server 22.04.5 LTS · Simulated load",
  "工作区设置": "Workspace settings",
  "新项目的默认 PyTorch 版本": "Default PyTorch version for new projects",
  "公共软件库": "Shared package library",
  "修改默认版本": "Change default version",
  "账号": "Account",
  "角色": "Role",
  "账号目录": "Account folder",
  "状态": "Status",
  "操作": "Actions",
  "启用": "Enabled",
  "停用": "Disabled",
  "取消管理员": "Revoke admin role",
  "设为管理员": "Make admin",
  "销户": "Delete account",
  "没有匹配的账号": "No matching accounts",
  "管理账号、角色与同名目录的创建和回收。": "Manage accounts, roles, and their workspace folders.",
  "创建账号": "Create account",
  "搜索账号或显示名称": "Search accounts or display names",
  "返回上级目录": "Parent folder",
  "建文件夹": "New folder",
  "新建文件": "New file",
  "文件夹": "Folder",
  "文本文件": "Text file",
  "这个文件夹是空的": "This folder is empty",
  "项目私有环境": "Private project environment",
  "共享只读环境": "Shared read-only environment",
  "使用中的软件版本": "Active package versions",
  "添加软件包": "Add package",
  "项目任务": "Project tasks",
  "停止任务": "Stop task",
  "运行模拟任务": "Run demo task",
  "已停止": "Stopped",
  "暂无任务记录": "No task history",
  "查看任务": "View task",
  "项目信息": "Project information",
  "文件": "Files",
  "环境与软件包": "Environment & packages",
  "任务与日志": "Tasks & logs",
  "运行中的任务": "Running tasks",
  "登录工作区": "Sign in to your workspace",
  "本地 UI 演示": "Local UI demo",
  "密码": "Password",
  "登录": "Sign in",
  "体验预置账号": "Try a demo account",
  "保存": "Save",
  "取消": "Cancel",
  "关闭": "Close",
  "项目名称": "Project name",
  "例如：机器人抓取实验": "e.g. Robot grasping study",
  "项目类型": "Project type",
  "公共 PyTorch 版本": "Shared PyTorch version",
  "首选 GPU": "Preferred GPU",
  "安装位置": "Install location",
  "我的当前项目": "My current project",
  "版本": "Version",
  "目标项目": "Target project",
  "请先创建项目": "Create a project first",
  "添加": "Add",
  "已在公共库": "Already in shared library",
  "安装到公共软件库": "Install to shared library",
  "项目已使用此版本": "Already used by this project",
  "使用此版本": "Use this version",
  "安装到项目": "Install to project",
  "发布后所有成员都能选择该版本，已有项目保留之前的版本。": "Members can select this version once published. Existing projects keep their versions.",
  "该版本可从公共库直接选用，选择仅对当前项目生效。": "This shared version will be selected for this project.",
  "此版本将保存在当前项目的私有环境中。": "This version will be stored in the project's private environment.",
  "最近一分钟的模拟利用率曲线": "Simulated utilization over the past minute",
  "最近 60 秒 · 模拟采样": "Last 60 seconds · Simulated samples",
  "设为项目首选 GPU": "Set as preferred GPU for",
  "运行中的项目需停止任务后切换 GPU。": "Stop a running task before switching its GPU.",
  "保存选择": "Save selection",
  "删除账号和同名文件夹": "Delete account and workspace",
  "启用账号": "Enable account",
  "停用账号": "Disable account",
  "取消管理员身份": "Revoke admin role",
  "授予管理员身份": "Grant admin role",
  "确认账号名": "Confirm account name",
  "角色变更后保留原账号、同名文件夹和项目。": "The account, folder and projects are retained when its role changes.",
  "该账号将退出工作区，正在运行的模拟任务将停止。": "This account will be signed out and its running demo tasks will stop.",
  "确认销户": "Delete account",
  "确认": "Confirm",
  "搜索工作区": "Search workspace",
  "搜索项目、软件包…": "Search projects and packages…",
  "搜索项目、软件包": "Search projects and packages",
  "没有匹配结果": "No results",
  "前往项目日志": "Open project log",
  "模拟任务已停止": "Demo task stopped",
  "所选 GPU 正在使用": "Selected GPU is in use",
  "选择其他 GPU": "Choose another GPU",
  "保存首选 GPU": "Save preferred GPU",
  "模拟计算": "Demo job",
  "项目环境已就绪": "Project environment ready",
  "模拟任务已开始": "Demo task started",
  "名称": "Name",
  "文件内容": "File content",
  "创建文件夹": "Create folder",
  "编辑文本文件": "Edit text file",
  "创建文本文件": "Create text file",
  "当前账号": "Current account",
  "切换演示身份": "Switch demo identity",
  "退出到登录页": "Sign out",
  "工作区默认环境": "Default workspace environment",
  "请先停止当前任务，再切换 GPU": "Stop the task before switching GPUs",
  "选择 GPU": "Choose GPU",
  "项目首选 GPU": "Preferred project GPU",
  "停止模拟任务": "Stop demo task",
  "登录账号": "Username",
  "例如：zhangsan": "e.g. zhangsan",
  "显示名称": "Display name",
  "初始密码": "Initial password",
  "创建后自动分配同名工作文件夹。": "A workspace folder with this username will be created.",
  "创建成员账号": "Create member account",
  "账号或密码不正确，或账号已停用。": "Invalid credentials or disabled account.",
  "新项目的默认版本已更新": "Default version updated",
  "请输入有效且不重复的项目名称。": "Enter a valid, unique project name.",
  "项目已创建": "Project created",
  "正在应用…": "Applying…",
  "已发布到公共软件库": "Published to the shared library",
  "请检查账号、显示名称和密码。": "Check the username, display name and password.",
  "该账号已存在。": "This account already exists.",
  "账号和同名工作目录已创建": "Account and workspace created",
  "账号名不匹配。": "Account name does not match.",
  "账号和同名目录已删除": "Account and workspace deleted",
  "账号设置已更新": "Account settings updated",
  "名称无效，或当前目录已有同名文件。": "Invalid name or an item with this name already exists.",
  "已保存到项目目录": "Saved to project folder",
  "该项目现在无法切换 GPU。": "The GPU cannot be changed for this project right now.",
  "模拟任务已停止，GPU 已释放": "Task stopped and GPU released",
  "项目首选 GPU 已保存": "Preferred GPU saved",
  "无法保存这次操作，请检查浏览器的本地存储后重试。": "Could not save. Check your browser storage and try again.",
  "群主": "Owner",
  "管理员": "Admin",
  "成员": "Member",
  "机器人仿真": "Robot simulation",
  "机械装配": "Mechanical assembly",
  "视觉识别": "Computer vision",
  "深度学习": "Deep learning",
  "科学计算": "Scientific computing",
  "计算机视觉": "Computer vision",
  "数据分析": "Data analysis",
  "可视化": "Visualization",
  "跳至主要内容": "Skip to main content",
  "图片库": "Image library",
  "项目封面": "Project cover",
  "更换封面": "Change cover",
  "使用项目默认图": "Use project artwork",
  "公共图库": "Shared library",
  "自定义上传": "Upload my image",
  "选择图片": "Choose image",
  "更换图片": "Replace image",
  "选择本地图片": "Choose a local image",
  "支持 JPG、PNG、WebP，最大 16 MB。": "JPG, PNG or WebP, up to 16 MB.",
  "自定义图片仅用于当前项目。": "Your upload is private to this project.",
  "公共图库为空": "The shared library is empty",
  "添加公共图片": "Add shared image",
  "编辑图片名称": "Rename image",
  "移出图库": "Remove from library",
  "图片名称": "Image name",
  "图片已加入公共图库": "Image added to shared library",
  "图片名称已更新": "Image renamed",
  "已移出公共图库": "Image removed from library",
  "已更新项目封面": "Project cover updated",
  "从图库移除后，已使用这张图的项目会保留封面。": "Projects that already use this image will keep their cover.",
  "请选择一张图片。": "Choose an image first.",
  "图片格式不支持，请选择 JPG、PNG 或 WebP。": "Choose a JPG, PNG or WebP image.",
  "图片超过 16 MB。": "The image is larger than 16 MB.",
  "图片无法读取，请重新选择。": "Could not read this image. Choose another one.",
  "正在处理图片…": "Processing image…",
  "图片名称不能为空。": "Enter an image name.",
  "图片存储失败，请检查可用空间后重试。": "Could not store the image. Check available space and try again.",
  "该图片已移出图库，请重新选择。": "This image was removed. Choose another.",
  "公共图片可供所有成员选为项目封面。": "Everyone can use shared images as project covers.",
  "双臂工作站": "Robot cell",
  "涡轮叶盘": "Turbine disk",
  "芯片阵列": "Chip array",
  "沿用当前封面": "Keep current cover",
  "保存封面": "Save cover",
  "使用图片": "Use image",
  "上传项目封面": "Upload project cover",
  "正在保存…": "Saving…",
  "请填写此字段。": "Complete this field.",
  "输入格式不正确。": "Check the input format.",
  "此内容太短。": "This value is too short.",
  "图片预览": "Image preview",
  "图库图片已加载": "Library image ready",
  "移除图片": "Remove image",
  "重命名": "Rename"
};
Object.assign(messages, opsMessages, {
  "服务与容器": "Services & containers",
  "请先停止项目任务和 Jupyter 会话，再切换 GPU": "Stop the project task and Jupyter session before switching GPUs.",
  "切换 GPU 前请停止项目任务和 Jupyter 会话。": "Stop the project task and Jupyter session before switching GPUs.",
  "该账号将退出工作区，项目任务和 Jupyter 会话会同时停止。": "The account will be signed out and its project tasks and Jupyter sessions stopped.",
  "代码编辑器": "Code editor",
  "返回文件列表": "Back to files",
  "文件名": "Filename",
  "代码内容": "File contents",
  "行": "Line",
  "列": "Column",
  "未保存": "Unsaved",
  "已保存": "Saved",
  "输入文件名": "Enter a filename",
  "放弃未保存的修改，返回文件列表？": "Discard unsaved changes and return to the file list?",
  "放弃未保存的修改，离开编辑器？": "Discard unsaved changes and leave the editor?",
  "文件或目录不可用。": "The file or folder is unavailable.",
  "文件已在其他页面更改。请复制当前修改，重新打开文件后合并。": "This file changed in another tab. Copy your edits and reopen the file to merge them.",
  "选择安装包文件": "Choose package file",
  "选用已有版本": "Use an existing version",
  "尚未入库 · 添加软件包": "No files yet · Add package",
  "导入的软件包": "Imported package",
  "已导入的安装包": "Imported archives",
  "下载文件": "Download file",
  "从链接下载或上传新的安装包，也可以选用库中已有的版本。": "Download or upload a new distribution, or select a version already in the library.",
  "此版本保存在当前项目中。": "This version is stored in this project.",
  "先创建一个项目，用于保存导入的软件包。": "Create a project to store your imported packages.",
  "安装包来源": "Package source",
  "下载链接": "Download link",
  "本地上传": "Local upload",
  "安装包直链": "Direct archive URL",
  "安装包文件": "Package file",
  "保存位置": "Save to",
  "整机公共软件库": "Server-wide shared library",
  "导入安装包": "Import distribution",
  "支持 .whl、.tar.gz、.zip，包名和版本从文件名识别。": "Choose a .whl, .tar.gz or .zip archive. Its filename supplies the package name and version.",
  "预览版将安装包文件保存在当前浏览器。": "This preview stores the package files in this browser.",
  "下载并添加": "Download and add",
  "上传并添加": "Upload and add",
  "正在下载完整安装包…": "Downloading package file…",
  "正在读取本地安装包…": "Reading local package file…",
  "请选择安装包文件。": "Choose a package file.",
  "正在保存安装包文件…": "Saving package file…",
  "安装包已加入公共库": "Package file added to the shared library",
  "安装包已加入项目": "Package file added to the project",
  "无法保存安装包，请检查浏览器存储空间或权限。": "Unable to save the file. Check browser storage space and permissions.",
  "无法读取此安装包文件。": "Unable to read this package file.",
  "请使用带包名和版本号的 .whl、.tar.gz 或 .zip 安装包。": "Choose a .whl, .tar.gz or .zip distribution with its package name and version in the filename.",
  "文件内容与安装包格式不符，请检查文件或使用指向安装包的直链。": "The file does not match the archive format. Check the file or use a direct archive URL.",
  "请输入指向安装包的 HTTPS 下载链接。": "Enter an HTTPS link to the package archive.",
  "无法读取下载链接。请检查网络和跨域访问权限，或下载文件后使用本地上传。": "Unable to read the link. Check connectivity and cross-origin access, or download the file and use Local upload.",
  "链接没有提供可识别的安装包文件名。请使用文件直链，或下载后通过本地上传。": "The link does not provide a recognizable distribution filename. Use a direct archive link or upload the downloaded file.",
  "文件下载中断，请重试。": "The file download was interrupted. Try again.",
  "无法向此位置添加软件包。": "You cannot add a package to this destination.",
  "此位置已保存同名安装包。": "An archive with this filename already exists at this destination."
});
const originalText = new WeakMap();
const attributes = ['title','aria-label','placeholder','alt'];
const originals = new WeakMap();
const count = (n,word) => n+' '+word+(Number(n)===1?'':'s');
function message(source) {
  if (Object.hasOwn(messages,source)) return messages[source];
  let m;
  if ((m=source.match(/^下载失败，HTTP (\d+)$/))) return 'Download failed · HTTP '+m[1];
  if ((m=source.match(/^(\d+) 个项目 · (\d+) 项任务运行中$/))) return count(m[1],'project')+' · '+count(m[2],'running task');
  if ((m=source.match(/^(\d+) 项$/))) return count(m[1],'item');
  if ((m=source.match(/^(\d+) 个版本$/))) return count(m[1],'version');
  if ((m=source.match(/^(.+?) · (\d+) 个版本$/))) return message(m[1])+' · '+count(m[2],'version');
  if ((m=source.match(/^([\d.]+) · 公共库可用$/))) return m[1]+' · Shared library';
  if ((m=source.match(/^(GPU \d+) · (使用中|空闲)$/))) return m[1]+' · '+message(m[2]);
  if ((m=source.match(/^已绑定 (GPU \d+)$/))) return 'Bound to '+m[1];
  if ((m=source.match(/^(群主|管理员|成员) · (\S+)$/))) return message(m[1])+' · '+m[2];
  if ((m=source.match(/^项目会保存在 (.+) 下。运行时检查所选 GPU 是否空闲。$/))) return 'Saved in '+m[1]+'. GPU availability is checked at launch.';
  if ((m=source.match(/^将移除这个演示账号及 (.+) 中的全部项目。输入账号名确认。$/))) return 'This removes the demo account and every project in '+m[1]+'. Type the username to confirm.';
  if ((m=source.match(/^已应用到项目「([\s\S]+)」$/))) return 'Applied to project “'+m[1]+'”';
  if ((m=source.match(/^账号目录：(.+)$/))) return 'Account folder: '+m[1];
  if ((m=source.match(/^(\d\d:\d\d\s+)(.+)$/))) return m[1]+message(m[2]);
  if (source.includes('\n')) return source.split('\n').map(message).join('\n');
  if (source.startsWith('· ')) return '· '+message(source.slice(2));
  return source;
}
export function translate(value) {
  if(prefs.lang!=='en')return value;
  return value.replace(/^(\s*)([\s\S]*?)(\s*)$/,(_,a,b,c)=>a+message(b)+c);
}
function localizeNode(node) {
  if(node.nodeType===3){
    if(node.parentElement?.closest('[translate=no],textarea,script,style,.runtime'))return;
    const seen=originalText.get(node);
    const source=seen?.output===node.data?seen.source:node.data;
    if(!/[\u3400-\u9fff]/.test(source))return;
    const output=translate(source);
    originalText.set(node,{source,output});
    if(node.data!==output)node.data=output;
    return;
  }
  if(node.nodeType!==1||node.closest('[translate=no],script,style'))return;
  for(const a of attributes){
    if(!node.hasAttribute(a))continue;
    const value=node.getAttribute(a),record=originals.get(node)||{},seen=record[a];
    const source=seen?.output===value?seen.source:value;
    if(!/[\u3400-\u9fff]/.test(source))continue;
    const output=translate(source);record[a]={source,output};originals.set(node,record);
    if(value!==output)node.setAttribute(a,output);
  }
}
export function localize(root) {
  localizeNode(root);
  if(root.nodeType!==1)return;
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT,{
    acceptNode:n=>n.nodeType===1&&n.matches('[translate=no],script,style,textarea,.runtime')?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT
  });
  while(walker.nextNode())localizeNode(walker.currentNode);
}
export function observeLanguage() {
  const observer=new MutationObserver(records=>{
    for(const r of records){
      if(r.type==='childList') { for(const n of r.addedNodes)localize(n); }
      else localizeNode(r.target);
    }
  });
  observer.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:attributes});
  localize(document.body);
}
