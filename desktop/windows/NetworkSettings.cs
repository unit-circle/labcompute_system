using System;
using System.IO;
using System.Drawing;
using System.Windows.Forms;
using System.Web.Script.Serialization;
namespace LabCompute.Desktop {
    public sealed class NetworkOptions {
        public string Mode {get;set;}
        public string Protocol {get;set;}
        public int ProxyPort {get;set;}
        public int ProjectPort {get;set;}
        public int BrowserPort {get;set;}
        public int ServicePort {get;set;}
        [ScriptIgnore] public bool Reverse {get{return Mode=="reverse"||Mode=="both";}}
        [ScriptIgnore] public bool Forward {get{return Mode=="local"||Mode=="both";}}
        public NetworkOptions(){Mode="direct";Protocol="http";ProxyPort=7897;ProjectPort=17890;BrowserPort=8888;ServicePort=8888;}
        static bool Port(int p){return p>0&&p<=65535;}
        public void Validate(){
            if(Array.IndexOf(new[]{"direct","local","reverse","both"},Mode)<0 ||
               (Protocol!="http"&&Protocol!="socks5h")||!Port(ProxyPort)||!Port(ProjectPort)||!Port(BrowserPort)||!Port(ServicePort))
                throw new InvalidDataException("连接设置无效。");
            if(Reverse&&Forward&&(ProxyPort==BrowserPort||ProjectPort==ServicePort))
                throw new InvalidDataException("双向模式中，同一端的两个端口必须不同。");
        }
        public bool ConflictsWith(int workspacePort){
            return (Forward&&BrowserPort==workspacePort)||(Reverse&&ProxyPort==workspacePort);
        }
        // Only the six editable fields cross the WebView boundary. The profile path stays native.
        public static NetworkOptions FromEditor(object fields){
            var map=fields as System.Collections.Generic.IDictionary<string,object>;
            if(map==null||map.Count!=6)throw new InvalidDataException();
            Func<string,object> get=key=>{object item;return map.TryGetValue(key,out item)?item:null;};
            Func<string,int> port=key=>{var value=get(key);return value is int?(int)value:0;};
            var next=new NetworkOptions{
                Mode=get("Mode") as string,Protocol=get("Protocol") as string,
                ProxyPort=port("ProxyPort"),ProjectPort=port("ProjectPort"),
                BrowserPort=port("BrowserPort"),ServicePort=port("ServicePort")
            };
            next.Validate();
            return next;
        }
        public static void Save(string path,object settings){
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            string temp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
            try{
                File.WriteAllText(temp,new JavaScriptSerializer().Serialize(settings));
                if(File.Exists(path))File.Replace(temp,path,null);else File.Move(temp,path);
            }finally{if(File.Exists(temp))File.Delete(temp);}
        }
        public static NetworkOptions Read(string path){
            if(!File.Exists(path))return new NetworkOptions();
            var value=new JavaScriptSerializer().Deserialize<NetworkOptions>(File.ReadAllText(path));
            if(value==null)throw new InvalidDataException("请重新设置连接模式。");
            value.Validate();return value;
        }
    }

    sealed class NetworkSettings : Form {
        readonly TableLayoutPanel grid=new TableLayoutPanel{AutoSize=true,Dock=DockStyle.Top,ColumnCount=2,Padding=new Padding(22)};
        readonly ComboBox modes=Choice(), protocols=Choice();
        readonly NumericUpDown proxy=Port(),remote=Port(),browser=Port(),service=Port();
        static readonly string[] ids={"direct","reverse","local","both"};
        public NetworkOptions Selection;
        static ComboBox Choice(){return new ComboBox{Dock=DockStyle.Fill,DropDownStyle=ComboBoxStyle.DropDownList};}
        static NumericUpDown Port(){return new NumericUpDown{Minimum=1,Maximum=65535,Dock=DockStyle.Fill};}
        void Row(string text,Control c){
            int n=grid.RowCount++;grid.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            grid.Controls.Add(new Label{AutoSize=true,Text=text,Font=new Font(Font,FontStyle.Bold),Anchor=AnchorStyles.Left,Margin=new Padding(2,9,16,9)},0,n);
            grid.Controls.Add(c,1,n);
        }
        void Toggle(Control c,bool enabled){
            var label=grid.GetControlFromPosition(0,grid.GetPositionFromControl(c).Row);
            c.Enabled=enabled;c.Visible=enabled;label.Visible=enabled;
        }
        public NetworkSettings(NetworkOptions current,string server){
            Text="连接模式 · "+server;Font=new Font("Microsoft YaHei UI",10);AutoScaleMode=AutoScaleMode.Dpi;
            StartPosition=FormStartPosition.CenterParent;ClientSize=new Size(615,460);AutoScroll=true;BackColor=Color.FromArgb(28,31,28);ForeColor=Color.WhiteSmoke;
            grid.BackColor=BackColor;
            grid.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));grid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));Controls.Add(grid);
            modes.Items.AddRange(new[]{"普通连接","反向代理 · 项目访问外网","本地转发 · 浏览项目服务","双向转发 · 同时开启"});
            protocols.Items.AddRange(new[]{"HTTP / Mixed","SOCKS5"});
            var heading=new Label{Text="SSH 连接设置",AutoSize=true,Font=new Font(Font.FontFamily,17,FontStyle.Bold),ForeColor=Color.FromArgb(196,230,157),Margin=new Padding(0,0,0,14)};
            grid.Controls.Add(heading,0,grid.RowCount++);grid.SetColumnSpan(heading,2);
            Row("连接模式",modes);Row("本机代理协议",protocols);Row("本机代理端口",proxy);Row("项目内代理端口",remote);
            Row("本机浏览器访问端口",browser);Row("项目服务端口",service);
            var hint=new Label{AutoSize=true,MaximumSize=new Size(325,0)};Row("生效范围",hint);
            modes.SelectedIndexChanged+=(s,e)=>{
                int i=modes.SelectedIndex;bool r=i==1||i==3,l=i>=2;
                Toggle(proxy,r);Toggle(remote,r);Toggle(protocols,r);Toggle(browser,l);Toggle(service,l);
                hint.Text=i==0?"工作台和受管 Jupyter 可照常使用。":"打开项目终端或连接 Jupyter 时启用。切换后请新开终端，已有 Notebook 内核需重启才能加载代理设置。";
            };
            modes.SelectedIndex=Array.IndexOf(ids,current.Mode);protocols.SelectedIndex=current.Protocol=="http"?0:1;
            proxy.Value=current.ProxyPort;remote.Value=current.ProjectPort;browser.Value=current.BrowserPort;service.Value=current.ServicePort;
            var buttons=new FlowLayoutPanel{AutoSize=true,Dock=DockStyle.Fill};
            var save=new Button{Text="保存",AutoSize=true};var cancel=new Button{Text="取消",DialogResult=DialogResult.Cancel,AutoSize=true};
            save.BackColor=Color.FromArgb(196,230,157);save.ForeColor=Color.Black;save.FlatStyle=FlatStyle.Flat;
            cancel.BackColor=Color.FromArgb(62,66,62);cancel.ForeColor=Color.White;cancel.FlatStyle=FlatStyle.Flat;
            buttons.Controls.Add(save);buttons.Controls.Add(cancel);Row("",buttons);AcceptButton=save;CancelButton=cancel;
            save.Click+=(s,e)=>{
                var next=new NetworkOptions{Mode=ids[modes.SelectedIndex],Protocol=protocols.SelectedIndex==0?"http":"socks5h",
                    ProxyPort=(int)proxy.Value,ProjectPort=(int)remote.Value,BrowserPort=(int)browser.Value,ServicePort=(int)service.Value};
                try{next.Validate();Selection=next;DialogResult=DialogResult.OK;}catch(Exception ex){MessageBox.Show(this,ex.Message);}
            };
        }
    }

    sealed class NewSshProfile : Form {
        readonly TableLayoutPanel box=new TableLayoutPanel{ColumnCount=2,AutoSize=true,Dock=DockStyle.Top,Padding=new Padding(20)};
        TextBox Field(string title,string value,bool browse=false){
            int row=box.RowCount++;box.Controls.Add(new Label{Text=title,AutoSize=true},0,row);
            var edit=new TextBox{Text=value,Width=350};box.Controls.Add(edit,1,row);
            if(browse){var pick=new Button{Text="浏览…",AutoSize=true};box.Controls.Add(pick,1,box.RowCount++);
                pick.Click+=(s,e)=>{using(var d=new OpenFileDialog()){if(d.ShowDialog(this)==DialogResult.OK)edit.Text=d.FileName;}};}
            return edit;
        }
        public SshWorkspace.Profile Profile;
        public NewSshProfile(string root){
            Text="设置 SSH 工作区";Font=new Font("Microsoft YaHei UI",10);AutoScaleMode=AutoScaleMode.Dpi;
            StartPosition=FormStartPosition.CenterParent;ClientSize=new Size(570,450);AutoScroll=true;Controls.Add(box);
            var host=Field("服务器主机名 / IP","");var user=Field("SSH 登录名","");var port=Field("SSH 端口","22");
            var backend=Field("服务器工作台端口","18748");var local=Field("本机工作台端口","18750");
            var identity=Field("已授权的身份文件","",true);var config=Field("SSH 配置文件（选填）","",true);
            var tip=new Label{Text="使用这台电脑自己的 SSH 密钥。首次连接前，请先通过 SSH 核对管理员提供的主机指纹。",MaximumSize=new Size(355,0),AutoSize=true};box.Controls.Add(tip,1,box.RowCount++);
            var next=new Button{Text="下一步 · 连接模式",AutoSize=true};box.Controls.Add(next,1,box.RowCount++);AcceptButton=next;
            next.Click+=(s,e)=>{try{
                string file=config.Text.Trim();
                if(file==""){Directory.CreateDirectory(root);file=Path.Combine(root,"client-ssh.conf");if(!File.Exists(file))using(File.Open(file,FileMode.CreateNew)){}}
                Profile=new SshWorkspace.Profile{host=host.Text.Trim(),user=user.Text.Trim(),port=int.Parse(port.Text),remotePort=int.Parse(backend.Text),
                    localPort=int.Parse(local.Text),identityFile=identity.Text.Trim(),configFile=file};
                SshWorkspace.Validate(Profile);DialogResult=DialogResult.OK;
            }catch(Exception){MessageBox.Show(this,"请检查主机、端口和本机 SSH 身份文件。");}};
        }
    }
}
