using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

// The framework target selects the Windows TLS defaults for the desktop process.
[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")]

namespace LabCompute.Desktop {
    static class Program {
        internal static bool AcceptAddress(string value, out Uri endpoint) {
            if (!Uri.TryCreate(value, UriKind.Absolute, out endpoint)) return false;
            bool httpAllowed = endpoint.Scheme == "http" && endpoint.IsLoopback;
            return (endpoint.Scheme == "https" || httpAllowed) && endpoint.UserInfo.Length == 0
                && endpoint.AbsolutePath == "/" && endpoint.Query.Length == 0 && endpoint.Fragment.Length == 0;
        }
        [STAThread] static void Main(string[] args) {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            if (args.Length == 1 && args[0] == "--version") return;
            DesktopInstance.Run();
        }
    }

    sealed partial class Workspace : Form {
        string storage = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "LabCompute", "Desktop");
        string sshProfilePath;
        SshWorkspace ssh;
        string settingsRoot;
        NetworkOptions network=new NetworkOptions();
        ProjectLink link;
        string linkedSocket;
        int linkEpoch;
        readonly System.Threading.SemaphoreSlim linkGate=new System.Threading.SemaphoreSlim(1,1);
        void ReleaseLink(){
            linkEpoch++;var old=link;link=null;linkedSocket=null;
            if(old!=null)old.Dispose();
        }
        string OptionsPath(SshWorkspace target){return Path.Combine(settingsRoot,"SSH",target.ProfileId,"connection.json");}
        bool ChooseMode(SshWorkspace target){
            using(var form=new NetworkSettings(NetworkOptions.Read(OptionsPath(target)),target.Name)){
                if(form.ShowDialog(this)!=DialogResult.OK)return false;
                var next=form.Selection;
                if(next.Forward&&next.BrowserPort==target.Endpoint.Port ||next.Reverse&&next.ProxyPort==target.Endpoint.Port){
                    MessageBox.Show(this,"工作台占用的本机端口不能用作代理或项目网页端口。");return false;
                }
                NetworkOptions.Save(OptionsPath(target),next);ReleaseLink();network=next;return true;
            }
        }
        void ConfigureSsh(bool changeServer=false){
            if(connecting)return;
            try{
                if(ssh!=null&&!changeServer){ChooseMode(ssh);return;}
                using(var form=new NewSshProfile(settingsRoot)){
                    if(form.ShowDialog(this)!=DialogResult.OK)return;
                    var target=new SshWorkspace(form.Profile,this);
                    if(view.Visible&&MessageBox.Show(this,"切换到 SSH 工作区将关闭当前工作区。已保存编辑内容后再继续。","切换连接",MessageBoxButtons.OKCancel)!=DialogResult.OK){target.Dispose();return;}
                    if(!ChooseMode(target)){target.Dispose();return;}
                    var path=Path.Combine(settingsRoot,"ssh-workspace.json");
                    NetworkOptions.Save(path,form.Profile);sshProfilePath=path;
                    File.Delete(Path.Combine(settingsRoot,"invitation-location.txt"));
                    if(frontend!=null){frontend.Dispose();frontend=null;}
                    foreach(Form tool in OwnedForms)tool.Close();
                    if(view.CoreWebView2!=null){view.Dispose();view=NewView();Controls.Add(view);}
                    ReleaseLink();CancelAi();server=null;
                    if(ssh!=null){ssh.Disconnected-=SshDisconnected;ssh.Dispose();}
                    PrepareSsh(target);ShowConnection("设置已保存。点击连接服务器。");
                }
            }catch(Exception ex){MessageBox.Show(this,ex.Message,"连接设置");}
        }
        async Task ImportInvitation(){
            if(connecting)return;
            using(var pick=new OpenFileDialog{Filter="LabCompute 连接文件 (*.labconnect)|*.labconnect",Title="导入实验室连接文件"}){
                if(pick.ShowDialog(this)!=DialogResult.OK)return;
                try{
                    var next=new SshWorkspace(pick.FileName,this);
                    if(view.Visible&&MessageBox.Show(this,"切换将断开当前工作区。继续？","切换工作区",MessageBoxButtons.OKCancel)!=DialogResult.OK){next.Dispose();return;}
                    foreach(Form tool in OwnedForms)tool.Close();
                    ReleaseLink();CancelAi();server=null;
                    if(frontend!=null){frontend.Dispose();frontend=null;}
                    if(view.CoreWebView2!=null){view.Dispose();view=NewView();Controls.Add(view);}
                    if(ssh!=null){ssh.Disconnected-=SshDisconnected;ssh.Dispose();}
                    sshProfilePath=pick.FileName;PrepareSsh(next);
                    Directory.CreateDirectory(settingsRoot);
                    File.WriteAllText(Path.Combine(settingsRoot,"invitation-location.txt"),sshProfilePath);
                    await OpenServer();
                }catch(Exception){ShowConnection("导入失败。请重新选择实验室发放的连接文件。");}
            }
        }
        void PrepareSsh(SshWorkspace target){
            ssh=target;ssh.Disconnected+=SshDisconnected;
            storage=Path.Combine(settingsRoot,"SSH",ssh.ProfileId);
            network=NetworkOptions.Read(OptionsPath(ssh));address.ReadOnly=true;address.Text=ssh.Destination;enter.Text="连接服务器";
        }
        async Task<int> ProjectPort(string socket,string token){
            int epoch=linkEpoch;
            await linkGate.WaitAsync();
            try{
                if(epoch!=linkEpoch||closing||ssh==null)throw new IOException("连接设置已更改，请重试。");
                int port=await ssh.NotebookPort(socket);
                if(epoch!=linkEpoch)throw new IOException("连接已更改。");
                if(network.Mode=="direct")return port;
                if(link!=null&&link.Ready&&linkedSocket==socket)return port;
                if(String.IsNullOrEmpty(token)||token.Length>512)throw new IOException("请重新打开项目会话以应用转发。");
                ReleaseLink();epoch=linkEpoch;
                var next=new ProjectLink(port,token,network);link=next;
                try{
                    await next.Start();
                    if(epoch!=linkEpoch)throw new IOException("连接已关闭。");
                    linkedSocket=socket;return port;
                }catch{next.Dispose();if(link==next)ReleaseLink();throw;}
            }finally{linkGate.Release();}
        }
        DesktopFrontend frontend;
        bool closing;
        readonly Panel connect = new Panel { Dock = DockStyle.Fill, BackColor = Color.FromArgb(22,24,22) };
        readonly TextBox address = new TextBox { Width = 398, Font = new Font("Microsoft YaHei UI",12) };
        readonly Label note = new Label { AutoSize = true, MaximumSize = new Size(470,0), ForeColor = Color.Gainsboro };
        readonly Button enter = new Button { Text = "连接工作区", Width = 170, Height = 44, FlatStyle = FlatStyle.Flat, BackColor = Color.FromArgb(196,230,157), ForeColor = Color.Black };
        static WebView2 NewView() { return new WebView2 { Dock = DockStyle.Fill, Visible = false, DefaultBackgroundColor = Color.FromArgb(17,18,17) }; }
        WebView2 view = NewView();
        readonly MenuStrip menu = new MenuStrip();
        Uri server;
        bool connecting;
        bool confirmed;

        public Workspace() {
            Text = "LabCompute"; Width = 1440; Height = 900; MinimumSize = new Size(660,460);
            StartPosition = FormStartPosition.CenterScreen; Font = new Font("Microsoft YaHei UI",10);
            AutoScaleMode = AutoScaleMode.Dpi;
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            var tools = new ToolStripMenuItem("工作区(&W)");
            tools.DropDownItems.Add("连接设置", null, (s,e) => ConnectionSettings());
            tools.DropDownItems.Add("SSH 连接模式…", null, (s,e) => ConfigureSsh());
            tools.DropDownItems.Add("导入实验室连接文件…",null,async(s,e)=>await ImportInvitation());
            tools.DropDownItems.Add("切换 SSH 服务器…", null, (s,e) => ConfigureSsh(true));
            tools.DropDownItems.Add("个人 AI 补全…", null, async (s,e) => await EditAi());
            tools.DropDownItems.Add("重新加载", null, (s,e) => { if(view.Visible && view.CoreWebView2 != null) view.Reload(); });
            tools.DropDownItems.Add("退出", null, (s,e) => Close());
            menu.Items.Add(tools);
            menu.Items.Add(new ToolStripMenuItem("全屏（F11）", null, (s,e) => Fullscreen()));
            menu.BackColor = Color.FromArgb(30,32,30); menu.ForeColor = Color.WhiteSmoke;
            MainMenuStrip = menu;
            var stack = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.TopDown, WrapContents = false, Padding = new Padding(26), BackColor = Color.FromArgb(30,33,30) };
            stack.Controls.Add(new Label { Text="LabCompute", AutoSize=true, Font=new Font("Segoe UI",28,FontStyle.Bold), ForeColor=Color.FromArgb(194,228,154) });
            stack.Controls.Add(new Label { Text="连接服务器", AutoSize=true, Margin=new Padding(3,14,3,10), Font=new Font("Microsoft YaHei UI",16,FontStyle.Bold), ForeColor=Color.WhiteSmoke });
            stack.Controls.Add(address);
            var modes=new Button{Text="SSH 连接模式…",AutoSize=true,FlatStyle=FlatStyle.Flat,ForeColor=Color.WhiteSmoke};
            modes.Click+=(s,e)=>ConfigureSsh();stack.Controls.Add(modes);
            var invite=new Button{Text="导入实验室连接文件…",AutoSize=true,FlatStyle=FlatStyle.Flat,ForeColor=Color.WhiteSmoke};
            invite.Click+=async(s,e)=>await ImportInvitation(); stack.Controls.Add(invite);
            stack.Controls.Add(note);
            enter.Margin = new Padding(3,18,3,3); stack.Controls.Add(enter);
            connect.Controls.Add(stack);
            Action center = () => stack.Location = new Point(Math.Max(4,(connect.Width-stack.Width)/2), Math.Max(4,(connect.Height-stack.Height)/2));
            stack.SizeChanged += (s,e) => center(); connect.Resize += (s,e) => center();
            Controls.Add(view); Controls.Add(connect); Controls.Add(menu);
            enter.Click += async (s,e) => await OpenServer();
            address.KeyDown += async (s,e) => { if(e.KeyCode==Keys.Enter) { e.SuppressKeyPress=true; await OpenServer(); } };
            Shown += async (s,e) => {
                settingsRoot=storage;
                string profile=Path.Combine(storage,"ssh-workspace.json");
                string location=Path.Combine(settingsRoot,"invitation-location.txt");
                if(File.Exists(location)){
                    string path=File.ReadAllText(location).Trim();
                    if(!File.Exists(path)){ShowConnection("原连接文件已移动，请重新导入。");return;}
                    profile=path;
                }
                if(File.Exists(profile)) {
                    sshProfilePath=profile;
                    try{
                        PrepareSsh(new SshWorkspace(profile,this));
                        if(!ssh.Imported&&!File.Exists(OptionsPath(ssh))&&!ChooseMode(ssh)){ShowConnection("可从 SSH 连接模式选择，或直接连接。");return;}
                        await OpenServer();
                    }catch(Exception ex){ShowConnection("SSH 配置读取失败。"+ex.Message);}
                    return;
                }
                string remembered = "";
                try { remembered = File.ReadAllText(Path.Combine(storage,"server.txt")).Trim(); } catch(IOException) {} catch(UnauthorizedAccessException) {}
                Uri previous;
                bool known=Program.AcceptAddress(remembered,out previous);
                if(known) {address.Text=previous.AbsoluteUri;await OpenServer();}
                else ShowConnection("填写管理员提供的 HTTPS 地址，或使用本机已配置的 SSH 工作区。");
            };
            FormClosed+=(s,e)=>{closing=true;ReleaseLink();if(frontend!=null)frontend.Dispose();if(ssh!=null)ssh.Dispose();};
        }
        void ConnectionSettings() {
            if(ssh!=null && view.Visible){ConfigureSsh();return;}
            ShowConnection(sshProfilePath==null ? "输入 LabCompute 服务地址。" : "使用已配置的 SSH 身份连接实验室服务器。");
        }
        void SshDisconnected() {
            if(closing || connecting) return;
            server=null;
            ReleaseLink();CancelAi();
            foreach(Form tool in OwnedForms) tool.Close();
            if(frontend!=null) {frontend.Dispose();frontend=null;}
            view.Dispose();
            view=NewView();
            Controls.Add(view);
            Text="LabCompute · "+ssh.Name+" · 未连接";
            ShowConnection("到 "+ssh.Destination+" 的 SSH 连接已断开。点击“连接服务器”重试。");
        }
        void ShowConnection(string message) {
            if(closing)return;
            CancelAi();view.Visible=false; connect.Visible=true; note.Text=message;
            if(address.ReadOnly) enter.Focus(); else {address.Focus();address.SelectAll();}
        }
        bool maximized;
        FormWindowState oldState;
        void Fullscreen() {
            if(!maximized) {
                oldState=WindowState; FormBorderStyle=FormBorderStyle.None; WindowState=FormWindowState.Maximized; menu.Visible=false;
            } else {
                FormBorderStyle=FormBorderStyle.Sizable; WindowState=oldState; menu.Visible=true;
            }
            maximized=!maximized;
        }
        protected override bool ProcessCmdKey(ref Message msg, Keys key) {
            if(key==Keys.F11){Fullscreen();return true;}
            if(key==(Keys.Control|Keys.L)){ConnectionSettings();return true;}
            return base.ProcessCmdKey(ref msg,key);
        }
        static Uri SafeDestination(string value) {
            Uri result;
            return Uri.TryCreate(value, UriKind.Absolute, out result) && result.UserInfo.Length==0
                && (result.Scheme=="https" || (result.Scheme=="http" && result.IsLoopback)) ? result : null;
        }
        static void Configure(CoreWebView2 core) {
            core.Settings.AreHostObjectsAllowed=false;
            core.Settings.IsWebMessageEnabled=false;
            core.Settings.UserAgent += " LabComputeDesktop/1.0";
            core.PermissionRequested += (s,e) => { e.State=CoreWebView2PermissionState.Deny; };
        }
        async Task OpenServer() {
            if(connecting) return;
            Uri candidate=null;
            if(sshProfilePath==null && !Program.AcceptAddress(address.Text.Trim(),out candidate)) { note.Text="请输入 HTTPS 服务根地址，本机也支持 http://127.0.0.1:端口/。";return; }
            connecting=true; enter.Enabled=false;
            try {
                note.Text="正在连接 "+(sshProfilePath==null ? candidate.Authority : "SSH 工作区")+"…";
                if(sshProfilePath==null) Text="LabCompute · "+candidate.Authority+" · 连接中";
                if(sshProfilePath!=null) {
                    if(ssh==null) {
                        PrepareSsh(new SshWorkspace(sshProfilePath,this));
                    }
                    address.Text=ssh.Destination;
                    Text="LabCompute · "+ssh.Name+" · 连接中";
                    await ssh.Connect();
                    candidate=ssh.Endpoint;
                }
                var request = (HttpWebRequest)WebRequest.Create(new Uri(candidate,"api/health"));
                request.AllowAutoRedirect=false; request.Timeout=6500; request.Proxy=candidate.IsLoopback?null:WebRequest.DefaultWebProxy;
                using (var response = await Task.Run(() => (HttpWebResponse)request.GetResponse())) {
                    if(response.StatusCode!=HttpStatusCode.OK) throw new IOException("服务器没有返回有效的健康状态。");
                    using(var reader=new StreamReader(response.GetResponseStream())) {
                        var buf=new char[1024]; int count=await reader.ReadBlockAsync(buf,0,buf.Length);
                        var health=new System.Web.Script.Serialization.JavaScriptSerializer().DeserializeObject(new string(buf,0,count)) as System.Collections.Generic.Dictionary<string,object>;
                        if(health==null || !health.ContainsKey("status") || !Object.Equals(health["status"],"ok") ||
                            !health.ContainsKey("mode") || !(Object.Equals(health["mode"],"local") || Object.Equals(health["mode"],"production")))
                            throw new IOException("这个地址没有返回 LabCompute 的健康状态。");
                    }
                }
                if(view.CoreWebView2==null) {
                    var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(storage,"WebView"),null);
                    await view.EnsureCoreWebView2Async(env); Configure(view.CoreWebView2);
                    view.CoreWebView2.Settings.IsWebMessageEnabled=true;
                    view.CoreWebView2.WebMessageReceived+=AiMessage;
                    view.CoreWebView2.NavigationStarting += (s,e) => {
                        CancelAi();
                        Uri dest=SafeDestination(e.Uri);
                        if(server==null || dest==null || !String.Equals(dest.GetLeftPart(UriPartial.Authority),server.GetLeftPart(UriPartial.Authority),StringComparison.OrdinalIgnoreCase)) e.Cancel=true;
                    };
                    view.CoreWebView2.NavigationCompleted += (s,e) => {
                        if(!e.IsSuccess) { if(e.WebErrorStatus!=CoreWebView2WebErrorStatus.OperationCanceled) ShowConnection("页面加载失败，请检查服务地址后重连。");return; }
                        if(!confirmed && server!=null) { confirmed=true; if(ssh==null)try{File.WriteAllText(Path.Combine(storage,"server.txt"),server.AbsoluteUri);} catch(IOException){} catch(UnauthorizedAccessException){} }
                    };
                    view.CoreWebView2.NewWindowRequested += (s,e) => {
                        e.Handled=true;
                        Uri destination=SafeDestination(e.Uri);
                        if(e.IsUserInitiated && destination!=null) OpenTool(destination);
                    };
                }
                if(closing) return;
                if(frontend==null)
                    frontend=DesktopFrontend.Attach(view.CoreWebView2,()=>server,
                        Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"front-end.zip"));
                if(ssh!=null) {
                    if(!ssh.IsReady()) throw new IOException("与服务器的 SSH 连接已断开。");
                    Text="LabCompute · "+ssh.Name+" ("+ssh.Destination+")";
                } else Text="LabCompute · "+candidate.Authority;
                server=candidate; confirmed=false;
                connect.Visible=false; view.Visible=true; view.CoreWebView2.Navigate(candidate.AbsoluteUri); view.Focus();
            } catch(WebView2RuntimeNotFoundException) {
                ShowConnection("此电脑缺少 Microsoft Edge WebView2 Runtime。安装微软官方运行时后重新打开。");
            } catch(Exception ex) {
                if(ssh!=null && !closing) {ssh.Stop();server=null;Text="LabCompute · "+ssh.Name+" · 未连接";}
                else if(candidate!=null && !closing) Text="LabCompute · "+candidate.Authority+" · 未连接";
                ShowConnection("连接失败。请核对服务器地址和网络，然后点击连接重试。 " + (ssh!=null&&ssh.Imported?"请确认邀请有效且服务器可达。":ex.Message));
            }
            finally {if(!closing)enter.Enabled=true;connecting=false;}
        }
        async void OpenTool(Uri destination) {
            var panel=new Form {Text="LabCompute · "+destination.Host, Width=1100, Height=800,StartPosition=FormStartPosition.CenterParent};
            var tool=new WebView2 {Dock=DockStyle.Fill};
            panel.Controls.Add(tool); panel.Show(this);
            try {
                var environment=view.CoreWebView2.Environment;
                bool notebook=destination.Host=="localhost" && destination.Scheme=="http" && destination.Query.StartsWith("?token=",StringComparison.Ordinal);
                bool privateTool=notebook || (destination.IsLoopback && network.Forward && destination.Port==network.BrowserPort);
                if(privateTool) {
                    var options=environment.CreateCoreWebView2ControllerOptions();
                    options.IsInPrivateModeEnabled=true;
                    options.ProfileName="Notebook"+Guid.NewGuid().ToString("N");
                    await tool.EnsureCoreWebView2Async(environment,options);
                } else await tool.EnsureCoreWebView2Async(environment);
                Configure(tool.CoreWebView2);
                tool.CoreWebView2.NavigationStarting+=(s,e)=>{ var next=SafeDestination(e.Uri);
                    if(next==null || (privateTool && next.Authority!=destination.Authority))e.Cancel=true; };
                tool.CoreWebView2.NewWindowRequested+=(s,e)=>{e.Handled=true;Uri u=SafeDestination(e.Uri);if(!privateTool&&e.IsUserInitiated&&u!=null)OpenTool(u);};
                tool.CoreWebView2.Navigate(destination.AbsoluteUri);
            } catch(Exception ex) { if(!panel.IsDisposed){ MessageBox.Show(panel,ex.Message,"LabCompute"); panel.Close(); } }
        }
    }
}
