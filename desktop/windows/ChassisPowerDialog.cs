using System;
using System.Drawing;
using System.IO;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace LabCompute.Desktop {
    internal sealed class ChassisPowerDialog : Form {
        readonly TextBox address=new TextBox(), user=new TextBox(), password=new TextBox {UseSystemPasswordChar=true};
        readonly Label status=new Label {AutoSize=true, MaximumSize=new Size(490,0)};
        readonly Button check=new Button {Text="查询机箱状态",AutoSize=true};
        readonly Button action=new Button {AutoSize=true,Enabled=false};
        readonly CancellationTokenSource closing=new CancellationTokenSource();
        readonly bool setup;
        ChassisPower.Reading last;
        internal string Address {get;private set;}
        internal ChassisPowerDialog(string endpoint,bool configure) {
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
            grid.Controls.Add(new Label{Text=setup?"使用独立管理口的 Redfish 服务。此电脑只保存机箱地址。":"请核对机箱地址。只有确认机箱已关机后，才能发出开机请求。",
                AutoSize=true,MaximumSize=new Size(460,0),ForeColor=Color.FromArgb(68,93,111),Margin=new Padding(3,0,3,18)});
            AddRow(grid,"管理控制器 HTTPS 地址",address);
            AddRow(grid,"BMC 账号",user);
            AddRow(grid,"BMC 密码（仅本次使用）",password);
            address.Text=endpoint;address.ReadOnly=!setup;
            status.MaximumSize=new Size(460,0);
            status.MinimumSize=new Size(460,40);
            status.ForeColor=Color.FromArgb(18,90,76);status.BackColor=Color.FromArgb(233,246,242);
            status.Padding=new Padding(11,9,11,9);status.Margin=new Padding(3,6,3,12);
            grid.Controls.Add(status);
            status.Text=setup?"填写独立管理口的地址，查询并核对机箱后保存。":"查询机箱状态后可开机。";
            var buttons=new FlowLayoutPanel {AutoSize=true,WrapContents=false,Margin=Padding.Empty};
            action.Text=setup?"保存此机箱":"开机";
            var close=new Button {Text="关闭",AutoSize=true,DialogResult=DialogResult.Cancel};
            foreach(var button in new[]{check,action,close}){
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
            buttons.Controls.AddRange(new Control[]{check,action,close});grid.Controls.Add(buttons);
            AcceptButton=check;CancelButton=close;
            EventHandler edited=(s,e)=>{last=null;action.Enabled=false;status.Text="请查询机箱状态。";};
            address.TextChanged+=edited;user.TextChanged+=edited;password.TextChanged+=edited;
            check.Click+=async(s,e)=>await Run(false);
            action.Click+=async(s,e)=>await Run(true);
            FormClosed+=(s,e)=>{closing.Cancel();password.Clear();};
        }
        static void AddRow(TableLayoutPanel grid,string label,TextBox field) {
            grid.Controls.Add(new Label{Text=label,AutoSize=true});
            field.Width=460;field.Margin=new Padding(3,5,3,12);
            field.ForeColor=Color.FromArgb(22,46,63);
            field.Font=new Font("Segoe UI",11);
            grid.Controls.Add(field);
        }
        static string Describe(ChassisPower.Reading r) {
            string state=r.State=="On"?"已开机":r.State=="Off"?"已关机":r.State;
            return r.Name+" · "+r.SystemUri.AbsolutePath+" · "+state;
        }
        async Task Run(bool submit) {
            var token=closing.Token;
            if(submit && last==null)return;
            if(submit && setup){Address=last.SystemUri.AbsoluteUri;DialogResult=DialogResult.OK;return;}
            if(submit && MessageBox.Show(this,"向此机箱发送开机请求？\n"+last.SystemUri.AbsoluteUri,"确认开机",
                MessageBoxButtons.OKCancel,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.OK)return;
            bool sending=false,accepted=false;
            check.Enabled=action.Enabled=address.Enabled=user.Enabled=password.Enabled=false;
            try{
                using(var bmc=new ChassisPower(address.Text.Trim(),user.Text.Trim(),password.Text)){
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
                    action.Enabled=setup ? last.Reset!=null && (last.CanStart || last.State=="On") : last.CanStart && last.State=="Off" && !accepted;
                }
            }catch(Exception ex){
                last=null;
                if(token.IsCancellationRequested)return;
                string reason=ex is InvalidDataException?ex.Message:
                    ex is TaskCanceledException?"控制器响应超时。":ex is HttpRequestException?"无法连接管理控制器，请检查管理网络及 HTTPS 证书信任。":"无法读取 Redfish 响应。";
                status.Text=(accepted?"开机已受理，待确认状态。 ":sending?"请重新查询机箱状态。 ":"")+reason;
            }finally{
                if(!token.IsCancellationRequested){check.Enabled=address.Enabled=user.Enabled=password.Enabled=true;}
            }
        }
    }
}
