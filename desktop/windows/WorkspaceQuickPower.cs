using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;

namespace LabCompute.Desktop {
    sealed partial class Workspace {
        CancellationTokenSource quickRequest,shutdownCheck;
        DateTime offHintUntil;
        string quickBinding,quickPhase,quickProof;
        int quickLeft,quickGeneration;

        // The proof stays in the document-created listener's closure. Page scripts
        // can read progress, but a plain web message is not a power gesture.
        string QuickPowerScript(){
            quickProof=Guid.NewGuid().ToString("N");
            using(var reader=new StreamReader(typeof(Workspace).Assembly.GetManifestResourceStream("PowerGesture.js")))
                return reader.ReadToEnd()+"('"+quickProof+"');";
        }
        bool IsPowerPage(Uri origin){
            Uri here;
            return !closing && origin!=null && server==origin && view.Visible && frontend!=null &&
                view.CoreWebView2!=null && Uri.TryCreate(view.CoreWebView2.Source,UriKind.Absolute,out here) &&
                here.GetLeftPart(UriPartial.Authority)==origin.GetLeftPart(UriPartial.Authority) &&
                here.AbsolutePath=="/" && (here.Fragment=="#power" || here.Fragment.StartsWith("#power?",StringComparison.Ordinal));
        }
        void CancelShutdownCheck(){
            var check=shutdownCheck;
            shutdownCheck=null;
            if(check!=null)check.Cancel();
        }
        void HideQuickPower(bool keepShutdownCheck=false){
            quickBinding=null;
            quickPhase=null;quickLeft=0;
            quickGeneration++;
            // Only the read-only confirmation may outlive a lost SSH tunnel.
            if(keepShutdownCheck && shutdownCheck!=null && quickRequest==shutdownCheck){
                quickRequest=null;
                return;
            }
            CancelShutdownCheck();
            if(quickRequest!=null)quickRequest.Cancel();
        }
        void ShowQuickPower(ChassisProfile p,string path){
            string key=p.VaultKey(path);
            if(quickBinding==key)return;
            HideQuickPower();
            quickBinding=key;
        }
        async Task QuickPowerGesture(string proof,string action){
            if(String.IsNullOrEmpty(quickProof) || proof!=quickProof || quickBinding==null || !IsPowerPage(server))return;
            if(action=="cancel"){
                if(quickRequest!=null && quickPhase=="countdown")quickRequest.Cancel();
                return;
            }
            if(action=="start" || action=="shutdown")await RunQuickPower(action=="start",false);
        }
        void QuickProgress(string phase,int left=0){
            if(!IsPowerPage(server))return;
            quickPhase=phase;
            quickLeft=left;
            view.CoreWebView2.PostWebMessageAsJson(codec.Serialize(new{type="power-progress",phase=phase,left=left}));
        }
        void SetOfflinePowerBusy(bool busy){
            // Disable every input, keeping the progress label readable on a dark background.
            foreach(var input in connectionInputs)input.Enabled=!busy;
            if(busy){
                wake.Text="核对中…";
                note.Text="正在核对机箱状态…";
            }
        }
        async Task ConfirmShutdown(ChassisPower bmc,Uri target,string path,string key,int epoch,
                                   CancellationTokenSource pending){
            shutdownCheck=pending;
            QuickProgress("waiting-off");
            Func<bool> current=()=>{
                if(closing || shutdownCheck!=pending || updating || connecting || epoch!=powerEpoch ||
                   path!=PowerPath(server))return false;
                var bound=ReadPower(path);
                return bound!=null && bound.Enabled && bound.QuickPower && bound.VaultKey(path)==key;
            };
            string result;
            try{result=await bmc.ObserveShutdown(target,pending.Token,current);}
            catch(Exception){result="unverified";}
            if(closing || shutdownCheck!=pending || pending.IsCancellationRequested)return;
            if(server==null && connect.Visible && path==PowerPath(null) && !updating && !connecting){
                note.Text=result=="confirmed-off"?"BMC 已确认机箱关机。":
                    result=="still-on"?"SSH 已断开，但 BMC 仍报告机箱开机。请查看远程控制台，未强制断电。":
                    "SSH 已断开，未能从 BMC 确认关机。请检查机箱状态，未再次发送关机请求。";
            }else if(quickBinding==key && epoch==powerEpoch){
                // An SSH keepalive can fail after Redfish already reported Off.
                if(result=="confirmed-off")offHintUntil=DateTime.UtcNow.AddMinutes(1);
                QuickProgress(result);
            }
        }
        async Task RunQuickPower(bool start,bool offline){
            if(quickRequest!=null || systemShutdownBusy || configuringChassis || closing || updating || connecting)return;
            var origin=offline?null:server;
            if(offline?(!start || view.Visible || !connect.Visible):(quickBinding==null || !IsPowerPage(origin)))return;
            CancelShutdownCheck();
            int epoch=powerEpoch,generation=quickGeneration;
            string path=PowerPath(origin);
            var p=ReadPower(path);
            if(p==null || !p.Enabled || !p.QuickPower){
                if(offline)OfflineBindingChanged();else QuickProgress("invalid");
                return;
            }
            var pending=new CancellationTokenSource();
            quickRequest=pending;
            var token=pending.Token;
            wake.Enabled=false;
            if(offline)SetOfflinePowerBusy(true);
            bool dispatching=false;
            try{
                string key=p.VaultKey(path);
                if(!offline && key!=quickBinding){QuickProgress("invalid");return;}
                var credential=ChassisVault.Read(key);
                if(credential==null){
                    if(!offline){QuickProgress("missing");return;}
                    note.Text="此电脑没有保存 BMC 登录信息，请重新配置 BMC。";
                    using(var dialog=new ChassisPowerDialog(p.Address,false,p.CertificateSha256))dialog.ShowDialog(this);
                    return;
                }
                if(!start){
                    for(int left=5;left>0;left--){
                        QuickProgress("countdown",left);
                        await Task.Delay(1000,token);
                    }
                }
                if(!offline)QuickProgress("checking");
                // Recheck the current owner after the cancellation window. Offline
                // access is limited to starting the previously enabled chassis.
                if(!offline && await PowerOwner(origin,path,epoch)!=p.Owner)
                    throw new InvalidDataException("群主登录已失效，操作已取消。");
                token.ThrowIfCancellationRequested();
                var current=ReadPower(path);
                if(closing || updating || connecting || epoch!=powerEpoch || path!=PowerPath(origin) ||
                   current==null || !current.Enabled || !current.QuickPower || current.VaultKey(path)!=key ||
                   (offline?view.Visible || !connect.Visible:!IsPowerPage(origin) || quickBinding!=key))
                    throw new InvalidDataException("工作区或绑定已变更，操作已取消。");
                using(var bmc=new ChassisPower(p.Address,credential.UserName,credential.Password,null,p.CertificateSha256)){
                    if(!offline)QuickProgress(start?"starting":"stopping");
                    var target=new Uri(p.Address);
                    dispatching=true;
                    bool sent=start?await bmc.Start(target,token):await bmc.Shutdown(target,token);
                    if(closing)return;
                    if(offline)note.Text=sent?"机箱已受理开机请求，系统启动后即可连接。":"机箱已开机，无需重复操作。";
                    else if(origin==server && epoch==powerEpoch && generation==quickGeneration && quickBinding==key){
                        if(!start && sent)await ConfirmShutdown(bmc,target,path,key,epoch,pending);
                        else QuickProgress(sent?"started":(start?"already-on":"already-off"));
                    }
                }
            }catch(Exception ex){
                if(closing)return;
                if(offline)note.Text=ex is InvalidDataException?ex.Message:
                    dispatching?"未收到机箱回执。请核对网络、证书及机箱状态，未自动重试。":"无法确认权限或读取本机配置，未发送请求。";
                else if(origin==server && epoch==powerEpoch && (generation==quickGeneration || quickBinding==null))
                    QuickProgress(ex is InvalidDataException?(dispatching?"rejected":"invalid"):
                        dispatching?"no-reply":token.IsCancellationRequested?"cancelled":"failed");
            }finally{
                if(shutdownCheck==pending)shutdownCheck=null;
                bool owned=quickRequest==pending;
                if(owned){
                    if(quickPhase!="confirmed-off")quickPhase=null;
                    quickLeft=0;quickRequest=null;
                }
                pending.Dispose();
                if(!closing && owned){
                    if(offline)SetOfflinePowerBusy(false);
                    RefreshWake();
                }
            }
        }
    }
}
