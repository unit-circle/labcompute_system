using System;
using System.Drawing;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace LabCompute.Desktop {
    sealed partial class Workspace {
        // Only native button clicks can start a request. A WebView message can
        // show or hide this strip, never pass a command, target or credential.
        readonly TableLayoutPanel quickBar=new TableLayoutPanel{Visible=false,Dock=DockStyle.Bottom,
            ColumnCount=4,RowCount=1,AutoSize=true,BackColor=Color.FromArgb(18,43,57),Padding=new Padding(18,8,16,8)};
        readonly Label quickStatus=new Label{ForeColor=Color.White,AutoSize=true,Anchor=AnchorStyles.Left,
            TextAlign=ContentAlignment.MiddleLeft};
        readonly Button quickStart=new Button{Text="一键开机"};
        readonly Button quickStop=new Button{Text="一键关机"};
        readonly Button quickCancel=new Button{Text="取消关机",Visible=false};
        CancellationTokenSource quickRequest;
        string quickBinding;

        void InitQuickPower(){
            quickBar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
            quickBar.Controls.Add(quickStatus,0,0);
            int column=1;
            foreach(var button in new[]{quickStart,quickStop,quickCancel}){
                quickBar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
                button.AutoSize=true;button.FlatStyle=FlatStyle.Flat;
                button.FlatAppearance.BorderSize=0;button.Padding=new Padding(12,4,12,4);
                button.ForeColor=quickStop==button?Color.White:Color.FromArgb(10,53,48);
                button.BackColor=quickStop==button?Color.FromArgb(180,57,48):
                    button==quickCancel?Color.White:Color.FromArgb(142,233,203);
                button.Cursor=Cursors.Hand;
                quickBar.Controls.Add(button,column++,0);
            }
            quickStart.Click+=async(s,e)=>await RunQuickPower(true,false);
            quickStop.Click+=async(s,e)=>await RunQuickPower(false,false);
            quickCancel.Click+=(s,e)=>{if(quickRequest!=null)quickRequest.Cancel();};
            Controls.Add(quickBar);
            FormClosed+=(s,e)=>HideQuickPower();
        }
        bool IsPowerPage(Uri origin){
            Uri here;
            return !closing && origin!=null && server==origin && view.Visible && frontend!=null &&
                view.CoreWebView2!=null && Uri.TryCreate(view.CoreWebView2.Source,UriKind.Absolute,out here) &&
                here.GetLeftPart(UriPartial.Authority)==origin.GetLeftPart(UriPartial.Authority) &&
                here.AbsolutePath=="/" && (here.Fragment=="#power" || here.Fragment.StartsWith("#power?",StringComparison.Ordinal));
        }
        void HideQuickPower(){
            quickBinding=null;
            if(quickRequest!=null)quickRequest.Cancel();
            quickBar.Visible=false;
        }
        void ShowQuickPower(ChassisProfile p,string path){
            string key=p.VaultKey(path);
            if(quickBinding==key && quickBar.Visible)return;
            HideQuickPower();
            quickBinding=key;
            quickStatus.Text="BMC   ·   "+new Uri(p.Address).Authority+"    正常关机前有 5 秒可取消";
            quickBar.SendToBack();
            quickBar.Visible=true;
        }
        async Task RunQuickPower(bool start,bool offline){
            if(quickRequest!=null || configuringChassis || closing || updating || connecting)return;
            var origin=offline?null:server;
            if(offline?(!start || view.Visible || !connect.Visible):(!quickBar.Visible || !IsPowerPage(origin)))return;
            int epoch=powerEpoch;
            string path=PowerPath(origin);
            var p=ReadPower(path);
            if(p==null || !p.Enabled || !p.QuickPower)return;
            var pending=new CancellationTokenSource();
            quickRequest=pending;
            var token=pending.Token;
            var status=offline?note:quickStatus;
            quickStart.Enabled=quickStop.Enabled=wake.Enabled=false;
            if(offline)connect.Enabled=false;
            bool dispatching=false;
            try{
                string key=p.VaultKey(path);
                if(!offline && key!=quickBinding)return;
                var credential=ChassisVault.Read(key);
                if(credential==null){
                    status.Text="此电脑没有保存 BMC 登录信息，请重新配置 BMC。";
                    if(offline)using(var dialog=new ChassisPowerDialog(p.Address,false,p.CertificateSha256))dialog.ShowDialog(this);
                    return;
                }
                if(!start){
                    quickCancel.Visible=true;
                    for(int left=5;left>0;left--){
                        status.Text=left+" 秒后正常关机，所有任务和连接将中断";
                        await Task.Delay(1000,token);
                    }
                }
                quickCancel.Visible=false;
                status.Text="正在核对机箱状态…";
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
                    dispatching=true;
                    var target=new Uri(p.Address);
                    bool sent=start?await bmc.Start(target,token):await bmc.Shutdown(target,token);
                    if(!closing)status.Text=sent?(start?"机箱已受理开机请求，系统启动后即可连接。":"机箱已受理正常关机请求，等待系统退出。"):
                        (start?"机箱已开机，无需重复操作。":"机箱已关机，无需重复操作。");
                }
            }catch(Exception ex){
                if(!closing)status.Text=ex is InvalidDataException?ex.Message:
                    !dispatching && token.IsCancellationRequested?"已取消，未发送电源请求。":
                    dispatching?"未收到机箱回执。请核对网络、证书及机箱状态，未自动重试。":"无法确认权限或读取本机配置，未发送请求。";
            }finally{
                quickRequest=null;pending.Dispose();
                if(!closing){
                    if(offline)connect.Enabled=true;
                    quickCancel.Visible=false;
                    quickStart.Enabled=quickStop.Enabled=wake.Enabled=true;
                }
            }
        }
    }
}
