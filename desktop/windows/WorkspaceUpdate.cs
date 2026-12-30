using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace LabCompute.Desktop {
    sealed partial class Workspace {
        DesktopRelease latestRelease;
        bool updating, installing;
        readonly CancellationTokenSource updateLifetime=new CancellationTokenSource();

        static bool InstalledDesktop() {
            try { return InstallLocations.ContainsExecutable(InstallLocations.Read(InstallLocations.UserData),Application.ExecutablePath); }
            catch(Exception) { return false; }
        }

        // Available even when the server, network tunnel or login page cannot open.
        Button AddUpdateButton(FlowLayoutPanel stack) {
            connect.AutoScroll=true;
            var button=new Button {AutoSize=true,Cursor=Cursors.Hand,FlatStyle=FlatStyle.Flat,ForeColor=Color.FromArgb(131,228,187)};
            button.FlatAppearance.BorderSize=0;
            Action reset=()=>button.Text=latestRelease!=null && latestRelease.Available && InstalledDesktop()
                ? "下载更新 · v"+latestRelease.Version
                : "检查更新 · v"+AppVersion.Number;
            reset();
            stack.Controls.Add(button);
            button.Click+=async(s,e)=>{
                if(updating || connecting)return;
                CancelShutdownCheck();
                var target=latestRelease;
                bool install=target!=null && target.Available && InstalledDesktop();
                note.Text=install ? "正在复核更新并下载安装包…" : "正在检查 GitHub 正式版本…";
                stack.Enabled=false;
                string error=await Update(install,install ? target.Version.ToString() : null,false,
                    ()=>connect.Visible && !view.Visible,
                    n=>{note.Text="正在下载更新 · "+(100*n/target.Size)+"%";});
                if(closing || IsDisposed)return;
                stack.Enabled=true;
                reset();
                if(error==null) {
                    if(install) { Close();return; }
                    note.Text=!latestRelease.Available ? (latestRelease.Version.ToString()==AppVersion.Number ? "当前已是最新版本。" : "当前版本高于已发布的稳定版，无需更新。") : InstalledDesktop()
                        ? "发现新版本 v"+latestRelease.Version+"，点击下方按钮下载并校验。"
                        : "请从 GitHub Releases 下载正式安装包。";
                    return;
                }
                switch(error) {
                    case "cancelled":note.Text="已取消更新。";break;
                    case "network":note.Text="无法连接 GitHub，请检查网络后重试。";break;
                    case "rate":note.Text="GitHub 暂时限制了请求，请稍后重试。";break;
                    case "release":case "integrity":case "changed":note.Text="版本或安装包校验未通过，请重新检查更新。";break;
                    case "busy":note.Text="请先保存并关闭其他工作台窗口。";break;
                    case "windows":note.Text="Windows 未能启动更新程序，请检查系统提示后重试。";break;
                    default:note.Text="更新未完成，请检查磁盘空间和安装目录权限。";break;
                }
            };
            FormClosing+=(s,e)=>{
                if(installing && e.CloseReason==CloseReason.UserClosing)e.Cancel=true;
                if(!e.Cancel)updateLifetime.Cancel();
            };
            return button;
        }

        async Task UpdateMessage(object sender,Uri origin,string type,object message,Action<object> reply) {
            object id=Completion.Field(message,"id");
            if(!(id is int) && (!(id is string) || ((string)id).Length>120))return;
            Func<bool> active=()=>!closing && frontend!=null && server==origin && !connecting &&
                !view.IsDisposed && view.Visible && sender==view.CoreWebView2;
            if(!active())return;
            bool install=type=="update-install";
            string error=null;
            if(type!="update-read") {
                error=await Update(install,Completion.Field(message,"version") as string,
                    Object.Equals(Completion.Field(message,"lang"),"en"),active,
                    n=>reply(new {type="update-progress",id=id,received=n,total=latestRelease.Size}));
            }
            bool restart=install && error==null;
            try {
                if(active())reply(new { type="update-result", id=id, current=AppVersion.Number, installed=InstalledDesktop(),
                    latest=latestRelease==null ? null : latestRelease.Version.ToString(),
                    available=latestRelease!=null && latestRelease.Available, size=latestRelease==null ? 0 : latestRelease.Size,
                    error=error, restarting=restart });
            } finally { if(restart && !closing)Close(); }
        }

        async Task<string> Update(bool install,string version,bool english,Func<bool> active,Action<long> report) {
            if(updating || connecting)return "busy";
            if(install && !InstalledDesktop())return "portable";
            if(install && (latestRelease==null || !latestRelease.Available || version!=latestRelease.Version.ToString()))return "changed";
            if(install && OwnedForms.Length!=0)return "busy";
            updating=true;
            var original=view;
            // Prevent edits between the frontend's unsaved-work check and the final prompt.
            if(install)original.Enabled=false;
            try {
                using(var updater=new DesktopUpdate()) {
                    if(!install) {
                        latestRelease=null;
                        latestRelease=await updater.Check(updateLifetime.Token);
                        return null;
                    }
                    var elapsed=Stopwatch.StartNew();
                    IProgress<long> progress=new Progress<long>(n=>{
                        if(updating && active() && latestRelease!=null && (elapsed.ElapsedMilliseconds>=100 || n==latestRelease.Size)) {
                            elapsed.Restart();
                            report(n);
                        }
                    });
                    await updater.Install(latestRelease,progress.Report,()=>{
                        if(!active())throw new UpdateFailure("session");
                        if(OwnedForms.Length!=0)throw new UpdateFailure("busy");
                        string prompt=english
                            ? "Install LabCompute v"+version+" and restart?\n\nThe GitHub installer passed SHA-256 verification. Save your work before continuing. Local connections will close. Your settings and server files are preserved."
                            : "安装 LabCompute v"+version+" 并重启工作台？\n\nGitHub 安装包已通过 SHA-256 校验。请先保存工作，更新会断开本机连接。个人设置和服务器文件会保留。";
                        var answer=MessageBox.Show(this,prompt,"LabCompute · "+(english?"Update":"应用更新"),
                            MessageBoxButtons.OKCancel,MessageBoxIcon.Information,MessageBoxDefaultButton.Button2);
                        if(!active())throw new UpdateFailure("session");
                        installing=answer==DialogResult.OK;
                        if(installing)Enabled=false;
                        return Task.FromResult(installing);
                    },updateLifetime.Token);
                    return null;
                }
            } catch(UpdateFailure ex) {
                if(ex.Message=="changed" || ex.Message=="integrity" || ex.Message=="release")latestRelease=null;
                return ex.Message;
            } catch(HttpRequestException) { return "network"; }
              catch(System.ComponentModel.Win32Exception) { return "windows"; }
              catch(OperationCanceledException) { return "network"; }
              catch(Exception) { return "local"; }
            finally {
                if(installing && !IsDisposed)Enabled=true;
                if(install && !original.IsDisposed)original.Enabled=true;
                installing=updating=false;
            }
        }
    }
}
