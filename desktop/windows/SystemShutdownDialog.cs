using System;
using System.Drawing;
using System.Windows.Forms;

namespace LabCompute.Desktop {
    internal sealed class SystemShutdownDialog : Form {
        const int ContentWidth=448;
        readonly bool dark;
        internal string Password {get;private set;}
        internal bool Remember {get;private set;}

        internal SystemShutdownDialog(string hostname,bool needsPassword,bool remembered,bool english,string workload,bool dark=false) {
            this.dark=dark;
            Text=english?"Shut down via OS":"通过系统关机";
            StartPosition=FormStartPosition.CenterParent;
            Font=new Font(english?"Segoe UI":"Microsoft YaHei UI",10);
            FormBorderStyle=FormBorderStyle.FixedDialog;
            MinimizeBox=MaximizeBox=ShowInTaskbar=false;
            AutoScaleDimensions=new SizeF(96,96);AutoScaleMode=AutoScaleMode.Dpi;
            AutoSize=true;AutoSizeMode=AutoSizeMode.GrowAndShrink;
            BackColor=dark?Color.FromArgb(24,35,43):Color.White;
            ForeColor=dark?Color.FromArgb(236,243,248):Color.FromArgb(20,46,66);
            var muted=dark?Color.FromArgb(180,201,215):Color.FromArgb(68,93,111);
            var warning=dark?Color.FromArgb(255,190,170):Color.FromArgb(153,51,37);
            var grid=new TableLayoutPanel {AutoSize=true,ColumnCount=1,Dock=DockStyle.Fill,Padding=new Padding(22,18,22,16)};
            Controls.Add(grid);
            var heading=Line(grid,hostname,ForeColor,4);
            heading.Font=new Font(Font.FontFamily,15,FontStyle.Bold);
            if(String.IsNullOrWhiteSpace(workload))workload=english?"Job status unavailable":"当前任务状态未知";
            Line(grid,workload,muted,12);
            var alert=Line(grid,english?"Shutdown will stop all jobs and disconnect SSH and Jupyter sessions.":
                "关机会中断所有任务、SSH 连接和 Jupyter 会话。",warning,16);
            alert.BackColor=dark?Color.FromArgb(66,41,39):Color.FromArgb(255,242,238);
            alert.Padding=new Padding(10,8,10,8);

            var buttons=new FlowLayoutPanel {AutoSize=true,WrapContents=false,Anchor=AnchorStyles.Right,Margin=Padding.Empty};
            var cancel=Choice(english?"Cancel":"取消",false);
            cancel.DialogResult=DialogResult.Cancel;
            CancelButton=cancel;
            var confirm=Choice(english?"Shut down":"确认关机",true);
            Control initial=cancel;
            if(needsPassword && !remembered){
                string title=english?"Owner power confirmation password":"群主电源确认密码";
                Line(grid,title,ForeColor,4);
                var input=new TextBox {UseSystemPasswordChar=true,AccessibleName=title,Width=ContentWidth,MaxLength=512,
                    BackColor=dark?Color.FromArgb(16,26,33):Color.White,ForeColor=ForeColor,
                    Font=new Font("Segoe UI",11),Margin=new Padding(3,0,3,8)};
                grid.Controls.Add(input);
                initial=input;
                var remember=new CheckBox {AutoSize=true,Text=english?"Remember on this PC only":"仅在这台电脑上记住",
                    Margin=new Padding(3,0,3,14)};
                grid.Controls.Add(remember);
                confirm.Enabled=false;
                input.TextChanged+=(s,e)=>confirm.Enabled=input.TextLength>0;
                confirm.Click+=(s,e)=>{
                    if(input.TextLength==0)return;
                    Password=input.Text;
                    Remember=remember.Checked;
                    DialogResult=DialogResult.OK;
                };
                FormClosed+=(s,e)=>input.Clear();
            }else{
                if(needsPassword){
                    Line(grid,english?"This server requires the saved password.":"此服务器将使用本机已保存的密码。",muted,12);
                    var forget=Choice(english?"Forget password and cancel":"忘记密码并取消关机",false);
                    forget.DialogResult=DialogResult.No;
                    buttons.Controls.Add(forget);
                }
                confirm.DialogResult=DialogResult.OK;
            }
            buttons.Controls.Add(cancel);
            buttons.Controls.Add(confirm);
            grid.Controls.Add(buttons);
            ActiveControl=initial;
        }

        static Label Line(TableLayoutPanel grid,string text,Color color,int after) {
            var label=new Label {AutoSize=true,Text=text,UseMnemonic=false,ForeColor=color,
                MinimumSize=new Size(ContentWidth,0),MaximumSize=new Size(ContentWidth,0),Margin=new Padding(3,0,3,after)};
            grid.Controls.Add(label);
            return label;
        }
        Button Choice(string text,bool destructive) {
            var button=new Button {Text=text,AutoSize=true,FlatStyle=FlatStyle.Flat,Cursor=Cursors.Hand,
                Margin=new Padding(7,2,3,2),Padding=new Padding(10,4,10,4),MinimumSize=new Size(86,34),
                BackColor=destructive?Color.FromArgb(161,54,37):BackColor};
            button.FlatAppearance.BorderColor=destructive?button.BackColor:
                dark?Color.FromArgb(81,109,128):Color.FromArgb(188,206,218);
            if(destructive){
                button.ForeColor=Color.White;
                var red=button.BackColor;
                button.EnabledChanged+=(s,e)=>button.FlatAppearance.BorderColor=button.BackColor=
                    button.Enabled?red:dark?Color.FromArgb(52,66,78):Color.FromArgb(232,237,241);
            }
            return button;
        }
        protected override void Dispose(bool disposing) {
            if(disposing)Password=null;
            base.Dispose(disposing);
        }
    }
}
