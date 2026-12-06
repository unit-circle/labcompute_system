using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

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
            stack.Controls.Add(note);
            enter.Margin = new Padding(3,18,3,3); stack.Controls.Add(enter);
            connect.Controls.Add(stack);
            Action center = () => stack.Location = new Point(Math.Max(4,(connect.Width-stack.Width)/2), Math.Max(4,(connect.Height-stack.Height)/2));
            stack.SizeChanged += (s,e) => center(); connect.Resize += (s,e) => center();
            Controls.Add(view); Controls.Add(connect); Controls.Add(menu);
            enter.Click += async (s,e) => await OpenServer();
            address.KeyDown += async (s,e) => { if(e.KeyCode==Keys.Enter) { e.SuppressKeyPress=true; await OpenServer(); } };
            Shown += async (s,e) => {
                string profile=Path.Combine(storage,"ssh-workspace.json");
                if(File.Exists(profile)) {
                    sshProfilePath=profile;
                    address.ReadOnly=true;
                    enter.Text="连接服务器";
                    await OpenServer();
                    return;
                }
                string remembered = "";
                try { remembered = File.ReadAllText(Path.Combine(storage,"server.txt")).Trim(); } catch(IOException) {} catch(UnauthorizedAccessException) {}
                Uri previous;
                bool known=Program.AcceptAddress(remembered,out previous);
                if(known) {address.Text=previous.AbsoluteUri;await OpenServer();}
                else ShowConnection("填写管理员提供的 HTTPS 地址，或使用本机已配置的 SSH 工作区。");
            };
            FormClosed+=(s,e)=>{closing=true;if(frontend!=null)frontend.Dispose();if(ssh!=null)ssh.Dispose();};
        }
        void ConnectionSettings() {
            ShowConnection(sshProfilePath==null ? "输入 LabCompute 服务地址。" : "使用已配置的 SSH 身份连接实验室服务器。");
        }
        void SshDisconnected() {
            if(closing || connecting) return;
            server=null;
            CancelAi();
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
                        ssh=new SshWorkspace(sshProfilePath,this);
                        ssh.Disconnected+=SshDisconnected;
                        storage=Path.Combine(storage,"SSH",ssh.ProfileId);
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
                ShowConnection("连接失败。请核对服务器地址和网络，然后点击连接重试。 " + ex.Message);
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
                if(notebook) {
                    var options=environment.CreateCoreWebView2ControllerOptions();
                    options.IsInPrivateModeEnabled=true;
                    options.ProfileName="Notebook"+Guid.NewGuid().ToString("N");
                    await tool.EnsureCoreWebView2Async(environment,options);
                } else await tool.EnsureCoreWebView2Async(environment);
                Configure(tool.CoreWebView2);
                tool.CoreWebView2.NavigationStarting+=(s,e)=>{ var next=SafeDestination(e.Uri);
                    if(next==null || (notebook && next.Authority!=destination.Authority))e.Cancel=true; };
                tool.CoreWebView2.NewWindowRequested+=(s,e)=>{e.Handled=true;Uri u=SafeDestination(e.Uri);if(!notebook&&e.IsUserInitiated&&u!=null)OpenTool(u);};
                tool.CoreWebView2.Navigate(destination.AbsoluteUri);
            } catch(Exception ex) { if(!panel.IsDisposed){ MessageBox.Show(panel,ex.Message,"LabCompute"); panel.Close(); } }
        }
    }
}
