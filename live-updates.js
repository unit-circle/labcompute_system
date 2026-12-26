import {t,esc,humanBytes,uploading} from './live-base.js';
import {prefs} from './appearance.js';

// Only the installed application contacts GitHub. No URLs, command lines,
// checksums or paths are accepted from the page by the native updater.
const supported=()=>navigator.userAgent.includes('LabComputeUpdate/1')&&window.chrome?.webview;
const messages=()=>({
  network:t('无法连接 GitHub，请检查网络后重试。','Cannot reach GitHub. Check your connection and try again.'),
  release:t('正式版的安装包或校验信息不完整，请稍后重试。','The release is missing a verified Windows installer. Try again later.'),
  integrity:t('安装包校验失败，已停止更新。','The installer failed verification. Update stopped.'),
  changed:t('发布版本已变化，请重新检查。','The release changed. Check again.'),
  busy:t('请先关闭项目终端、编辑窗口或其他正在更新的实例。','Close project terminals, editors or other instances running an update first.'),
  local:t('无法写入更新文件，请检查磁盘空间和目录权限。','Cannot write the update. Check available space and permissions.'),
  portable:t('请先使用 Windows 安装包安装桌面端。','Use the Windows installer to enable in-app updates.'),
  windows:t('Windows 未能启动安装程序。请检查系统提示后重试。','Windows could not launch the installer. Check system notifications and retry.'),
  session:t('请重新打开桌面应用后再试。','Reopen the desktop application and try again.'),
  rate:t('检查过于频繁，请稍后重试。','Too many checks. Try again later.'),
  timeout:t('未收到桌面端响应，请稍后重试。','The desktop application did not respond. Try again later.'),
  cancelled:t('已取消更新，当前版本保持不变。','Update cancelled. Your current version is unchanged.'),
  work:t('请先保存编辑内容并等待上传完成。','Save your edits and let uploads finish first.')
});

const manual=()=>'<p class="live-hint">'+t('从 GitHub 正式版下载 LabCompute-Setup-x64.exe，覆盖安装一次即可启用应用内更新。','Run LabCompute-Setup-x64.exe from the latest GitHub release once to enable in-app updates.')+'</p><code>github.com/unit-circle/labcompute_system/releases/latest</code>';
export function updatePanel(){
  return '<section class="update-panel" data-update-panel><header><div><h2>'+t('桌面应用更新','Desktop updates')+'</h2><p>LabCompute · Windows x64</p></div><span class="live-pill">'+t('稳定版','Stable')+'</span></header>'+
    (!supported()?manual():
      '<dl><div><dt>'+t('当前版本','Current version')+'</dt><dd data-current>—</dd></div><div><dt>'+t('最新版本','Latest version')+'</dt><dd data-latest>—</dd></div></dl>'+
      '<div class="update-check"><div><p role="status" aria-live="polite"></p><progress hidden></progress></div><div class="actions"><button type="button" class="btn primary" data-check>'+t('检查更新','Check for updates')+'</button><button type="button" class="btn primary" data-install hidden>'+t('下载并更新','Download update')+'</button></div></div>'+
      '<div data-manual hidden>'+manual()+'</div><p class="update-note">'+t('仅从官方 GitHub 仓库获取正式版。下载并校验后，由你确认重启应用。请先保存工作，更新期间 SSH 连接会断开，本机配置会保留。','Only stable releases from the official GitHub repository are used. Confirm the restart after verification. Save your work first. SSH connections will close and local preferences will be retained.')+'</p>')+'</section>';
}

let sequence=0;
export function mountUpdates(shell,signal,dirty){
  const panel=shell.querySelector('[data-update-panel]'),bridge=supported();
  if(!panel||!bridge)return;
  const find=name=>panel.querySelector(name),status=find('[role=status]'),progress=find('progress');
  const check=find('[data-check]'),install=find('[data-install]');
  let pending=null,timer,version=null;
  const notify=(message,error=false)=>{
    status.textContent=message;
    status.classList.toggle('update-error',error);
  };
  function finish(result){
    clearTimeout(timer);
    pending=null;
    panel.removeAttribute('aria-busy');
    check.disabled=install.disabled=Boolean(result.restarting);
    progress.hidden=true;
    if(result.current)find('[data-current]').textContent='v'+result.current;
    version=result.available&&result.latest&&!result.error?result.latest:null;
    find('[data-latest]').textContent=result.latest?'v'+result.latest:'—';
    const portable=result.installed===false||result.error==='portable';
    find('[data-manual]').hidden=!portable;
    install.hidden=portable||!version||Boolean(result.restarting);
    check.classList.toggle('primary',install.hidden);
    if(result.restarting)notify(t('校验通过，正在重启应用…','Verified. Restarting the application…'));
    else if(result.error)notify(messages()[result.error]||messages().session,result.error!=='cancelled');
    else if(version)notify(t('有新版本可用','An update is available')+(result.size?' · '+humanBytes(result.size):''));
    else if(result.current&&result.latest&&result.current!==result.latest)notify(t('当前版本高于已发布的稳定版，无需更新。','Your version is newer than the latest stable release.'));
    else if(result.latest)notify(t('当前已是最新版本。','You are up to date.'));
    else notify(t('检查是否有新的稳定版本。','Check for a new stable release.'));
  }
  function request(action){
    if(pending!==null)return;
    if(action==='install'&&(!version||dirty()||uploading())){
      notify(messages().work,true);return;
    }
    pending=++sequence;
    check.disabled=install.disabled=true;
    panel.setAttribute('aria-busy','true');
    notify(action==='install'?t('正在准备下载…','Preparing download…'):action==='read'?t('正在读取版本…','Reading version…'):t('正在检查更新…','Checking for updates…'));
    if(action==='install'){progress.removeAttribute('value');progress.hidden=false}
    // The native download includes an interactive restart confirmation.
    if(action!=='install')timer=setTimeout(()=>finish({error:'timeout'}),action==='read'?5000:45000);
    try{bridge.postMessage({type:'update-'+action,id:pending,lang:prefs.lang,...(action==='install'?{version}: {})})}
    catch{finish({error:'session'})}
  }
  function receive({data}){
    if(pending===null||data?.id!==pending||!panel.isConnected)return;
    if(data.type==='update-result')finish(data);
    else if(data.type==='update-progress'&&data.total>0){
      progress.max=data.total;progress.value=data.received;
      notify((data.received===data.total?t('正在校验…','Verifying…'):t('正在下载','Downloading'))+' '+humanBytes(data.received)+' / '+humanBytes(data.total));
    }
  }
  bridge.addEventListener('message',receive);
  signal.addEventListener('abort',()=>{clearTimeout(timer);bridge.removeEventListener('message',receive)},{once:true});
  check.onclick=()=>request('check');
  install.onclick=()=>request('install');
  request('read');
}
