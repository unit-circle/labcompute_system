using System;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace LabCompute.Desktop {
    internal sealed class ChassisPowerDialog : Form {
        readonly TextBox address=new TextBox(), user=new TextBox(), password=new TextBox {UseSystemPasswordChar=true};
        readonly TextBox fingerprint=new TextBox {CharacterCasing=CharacterCasing.Upper,Multiline=true,WordWrap=true};
        readonly CheckBox pinMode=new CheckBox {AutoSize=true,Text="仅信任此机箱的 SHA-256 证书指纹"};
        readonly CheckBox remember=new CheckBox {AutoSize=true,Text="在此电脑启用一键开关机"};
        readonly Button forget=new Button {AutoSize=true,Text="关闭快捷操作并移除凭据",Visible=false};
        readonly Button verify=new Button {Text="验证证书",AutoSize=true};
        readonly Label status=new Label {AutoSize=true, MaximumSize=new Size(490,0)};
        readonly Button check=new Button {Text="查询机箱状态",AutoSize=true};
        readonly Button action=new Button {AutoSize=true,Enabled=false};
        readonly CancellationTokenSource closing=new CancellationTokenSource();
        readonly bool setup;
        bool saveAfterQuery;
        ChassisPower.Reading last;
        internal string Address {get;private set;}
        internal string CertificateSha256 {get;private set;}
        internal NetworkCredential SavedLogin {get;private set;}
        internal void ShowRemembered() {
            remember.Checked=true;
            forget.Visible=true;
        }
        void CompleteSetup() {
            Address=last.SystemUri.AbsoluteUri;
            if(remember.Checked)SavedLogin=new NetworkCredential(user.Text.Trim(),password.Text);
            DialogResult=DialogResult.OK;
        }
        internal ChassisPowerDialog(string endpoint,bool configure,string savedPin=null) {
            setup=configure;
            Text=setup?"配置远程开机":"远程开机";
            StartPosition=FormStartPosition.CenterParent; Font=new Font("Microsoft YaHei UI",10);
            AutoScaleMode=AutoScaleMode.Dpi; MinimizeBox=false;MaximizeBox=false;
            AutoSize=true;AutoSizeMode=AutoSizeMode.GrowAndShrink;
            BackColor=Color.White;ForeColor=Color.FromArgb(20,46,66);FormBorderStyle=FormBorderStyle.FixedDialog;
            var grid=new TableLayoutPanel {AutoSize=true,ColumnCount=1,Padding=new Padding(23,18,23,16),Dock=DockStyle.Fill};
            Controls.Add(grid);
            grid.Controls.Add(new Label{Text=setup?"绑定管理控制器":"远程开机",AutoSize=true,
                Font=new Font(Font.FontFamily,15,FontStyle.Bold),Margin=new Padding(3,0,0,5)});
            grid.Controls.Add(new Label{Text=setup?"先核对机箱。开启快捷操作后，无需重复输入密码。":"请核对机箱地址。只有确认机箱已关机后，才能发出开机请求。",
                AutoSize=true,MaximumSize=new Size(494,0),ForeColor=Color.FromArgb(68,93,111),Margin=new Padding(3,0,3,12)});
            AddRow(grid,"管理控制器 HTTPS 地址",address);
            address.Text=endpoint;address.ReadOnly=!setup;
            pinMode.Checked=savedPin!=null;
            pinMode.Enabled=setup;
            pinMode.Visible=setup || pinMode.Checked;
            pinMode.Margin=new Padding(3,0,3,5);
            grid.Controls.Add(pinMode);
            fingerprint.Font=new Font("Consolas",10);
            fingerprint.Size=new Size(494,44);
            fingerprint.Margin=new Padding(3,0,3,6);
            fingerprint.AccessibleName="BMC 证书 SHA-256 指纹";
            fingerprint.ReadOnly=!setup;
            fingerprint.Visible=pinMode.Checked;
            fingerprint.Text=savedPin??"";
            grid.Controls.Add(fingerprint);
            var hint=new Label{AutoSize=true,MaximumSize=new Size(494,0),ForeColor=Color.FromArgb(68,93,111),
                Margin=new Padding(3,0,3,10)};
            Action describeTrust=()=>{
                hint.Text=!pinMode.Checked?"使用 Windows 证书验证。":
                    setup?"请粘贴已核对的完整指纹。验证证书无需登录。":
                    "指纹已绑定。证书变更后，请由群主重新核对。";
            };
            describeTrust();grid.Controls.Add(hint);
            AddRow(grid,"BMC 用户名",user);
            AddRow(grid,setup?"BMC 密码":"BMC 密码（仅本次使用）",password);
            if(setup){
                var options=new FlowLayoutPanel{AutoSize=true,WrapContents=false,Margin=Padding.Empty};
                remember.Anchor=AnchorStyles.Left;
                forget.FlatStyle=FlatStyle.Flat;forget.FlatAppearance.BorderSize=0;
                forget.ForeColor=Color.FromArgb(157,63,48);forget.Cursor=Cursors.Hand;
                forget.DialogResult=DialogResult.No;
                options.Controls.AddRange(new Control[]{remember,forget});grid.Controls.Add(options);
                grid.Controls.Add(new Label{Text="勾选后，Windows 凭据管理器会为当前用户保存 BMC 登录信息。请仅在个人电脑上启用。",
                    AutoSize=true,MaximumSize=new Size(494,0),ForeColor=Color.FromArgb(68,93,111)});
            }
            status.MaximumSize=new Size(494,0);
            status.MinimumSize=new Size(494,40);
            status.ForeColor=Color.FromArgb(18,90,76);status.BackColor=Color.FromArgb(233,246,242);
            status.Padding=new Padding(11,9,11,9);status.Margin=new Padding(3,6,3,12);
            grid.Controls.Add(status);
            status.Text=!setup?"查询机箱状态后可开机。":String.IsNullOrEmpty(endpoint)?
                "填写独立管理口的地址，查询并核对机箱后保存。":"已绑定此机箱。输入一次 BMC 账号和密码即可启用快捷操作。";
            var buttons=new FlowLayoutPanel {AutoSize=true,WrapContents=false,Margin=Padding.Empty};
            action.Text=setup?"保存此机箱":"开机";
            var close=new Button {Text="关闭",AutoSize=true,DialogResult=DialogResult.Cancel};
            foreach(var button in new[]{verify,check,action,close}){
                button.FlatStyle=FlatStyle.Flat;button.Cursor=Cursors.Hand;
                button.Padding=new Padding(10,4,10,4);button.Margin=new Padding(3,3,7,3);
                button.BackColor=Color.White;
                button.FlatAppearance.BorderColor=Color.FromArgb(188,206,218);
                button.FlatAppearance.MouseOverBackColor=Color.FromArgb(236,245,247);
            }
            Action highlight=()=>{
                var primary=action.Enabled?action:check;
                foreach(var button in new[]{check,action}){
                    bool on=button==primary;
                    button.ForeColor=on?Color.White:ForeColor;
                    button.BackColor=on?Color.FromArgb(0,118,97):Color.White;
                    button.FlatAppearance.BorderColor=on?button.BackColor:Color.FromArgb(188,206,218);
                    button.FlatAppearance.MouseOverBackColor=on?Color.FromArgb(0,94,78):Color.FromArgb(236,245,247);
                }
            };
            action.EnabledChanged+=(s,e)=>highlight();highlight();
            buttons.Controls.AddRange(new Control[]{verify,check,action,close});grid.Controls.Add(buttons);
            AcceptButton=check;CancelButton=close;
            EventHandler edited=(s,e)=>{last=null;action.Enabled=false;SetStatus(saveAfterQuery?"点击「验证并保存」即可启用，无需单独验证证书。":"请查询机箱状态。",false);};
            address.TextChanged+=(s,e)=>{fingerprint.Clear();password.Clear();edited(s,e);};
            pinMode.CheckedChanged+=(s,e)=>{
                fingerprint.Visible=pinMode.Checked;password.Clear();describeTrust();edited(s,e);
                if(pinMode.Checked)fingerprint.Focus();
            };
            fingerprint.TextChanged+=(s,e)=>{password.Clear();edited(s,e);};
            user.TextChanged+=edited;password.TextChanged+=edited;
            EventHandler updateSaveMode=(s,e)=>{
                saveAfterQuery=setup && remember.Checked && !String.IsNullOrEmpty(endpoint) &&
                    address.Text==endpoint && pinMode.Checked==(savedPin!=null) && fingerprint.Text==(savedPin??"");
                check.Text=saveAfterQuery?"验证并保存":"查询机箱状态";
                action.Visible=!saveAfterQuery;
                if(setup && saveAfterQuery)SetStatus("输入 BMC 账号和密码，点击「验证并保存」即可。",false);
                else if(setup && s==remember)SetStatus("查询机箱状态，核对后保存。",false);
            };
            remember.CheckedChanged+=updateSaveMode;address.TextChanged+=updateSaveMode;
            fingerprint.TextChanged+=updateSaveMode;pinMode.CheckedChanged+=updateSaveMode;
            verify.Click+=async(s,e)=>await Run(false,true);
            check.Click+=async(s,e)=>await Run(false);
            action.Click+=async(s,e)=>await Run(true);
            FormClosed+=(s,e)=>{closing.Cancel();password.Clear();};
        }
        static void AddRow(TableLayoutPanel grid,string label,TextBox field) {
            grid.Controls.Add(new Label{Text=label,AutoSize=true});
            field.Width=494;field.Margin=new Padding(3,4,3,10);
            field.AccessibleName=label;
            field.ForeColor=Color.FromArgb(22,46,63);
            field.Font=new Font("Segoe UI",11);
            grid.Controls.Add(field);
        }
        static string Describe(ChassisPower.Reading r) {
            string state=r.State=="On"?"已开机":r.State=="Off"?"已关机":r.State;
            return r.Name+" · "+r.SystemUri.AbsolutePath+" · "+state;
        }
        void SetStatus(string text,bool error) {
            status.ForeColor=error?Color.FromArgb(150,49,35):Color.FromArgb(18,90,76);
            status.BackColor=error?Color.FromArgb(255,241,237):Color.FromArgb(233,246,242);
            status.Text=text;
        }
        async Task Run(bool submit,bool verifyOnly=false) {
            var token=closing.Token;
            if(submit && last==null)return;
            if(submit && setup){CompleteSetup();return;}
            if(submit && MessageBox.Show(this,"向此机箱发送开机请求？\n"+last.SystemUri.AbsoluteUri,"确认开机",
                MessageBoxButtons.OKCancel,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.OK)return;
            bool sending=false,accepted=false;
            remember.Enabled=forget.Enabled=false;
            verify.Enabled=pinMode.Enabled=fingerprint.Enabled=false;
            check.Enabled=action.Enabled=address.Enabled=user.Enabled=password.Enabled=false;
            try{
                string pin=ChassisPower.NormalizeFingerprint(pinMode.Checked?fingerprint.Text:null);
                SetStatus("正在验证管理口证书…",false);
                if(verifyOnly) {
                    last=null;
                    string result=await ChassisPower.CheckCertificate(address.Text.Trim(),pin,token);
                    if(!token.IsCancellationRequested)SetStatus(result,false);
                    return;
                }
                using(var bmc=new ChassisPower(address.Text.Trim(),user.Text.Trim(),password.Text,null,pin)){
                    if(submit){
                        sending=true;status.Text="正在核对状态并提交开机请求…";
                        accepted=await bmc.Start(last.SystemUri,token);
                        if(token.IsCancellationRequested)return;
                        status.Text=accepted?"控制器已受理，正在确认机箱状态…":"机箱已经开机。";
                    }else status.Text="正在读取管理控制器…";
                    for(int i=0;;i++){
                        last=await bmc.Read(token);
                        if(token.IsCancellationRequested)return;
                        if(!accepted || last.State=="On" || i>=6)break;
                        await Task.Delay(3000,token);
                    }
                    status.Text=(accepted && last.State!="On"?"开机已受理，尚未确认开机。 ":"")+Describe(last);
                    if(last.Reset==null)status.Text+=" · 控制器未提供开机操作";
                    CertificateSha256=pin;
                    action.Enabled=setup ? last.Reset!=null && (last.CanStart || last.State=="On") : last.CanStart && last.State=="Off" && !accepted;
                    if(action.Enabled && saveAfterQuery){
                        if(last.SystemUri.AbsoluteUri.TrimEnd('/')!=address.Text.Trim().TrimEnd('/'))
                            throw new InvalidDataException("机箱地址已变更，请核对后重新绑定。");
                        CompleteSetup();
                    }
                }
            }catch(Exception ex){
                last=null;
                if(token.IsCancellationRequested)return;
                string reason=ex is InvalidDataException?ex.Message:
                    ex is TaskCanceledException?"控制器响应超时。":ex is HttpRequestException?
                    (pinMode.Checked?"无法建立可信连接。请检查网络、证书有效期及 SHA-256 指纹。":
                    "请检查网络与 Windows 证书信任。自签名机箱可在配置时核对指纹。"):"无法读取 Redfish 响应。";
                SetStatus((accepted?"开机已受理，待确认状态。 ":sending?"请重新查询机箱状态。 ":"")+reason,true);
            }finally{
                if(!token.IsCancellationRequested){
                    remember.Enabled=forget.Enabled=true;
                    verify.Enabled=fingerprint.Enabled=check.Enabled=address.Enabled=user.Enabled=password.Enabled=true;
                    pinMode.Enabled=setup;
                }
            }
        }
    }
}
