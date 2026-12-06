using System;
using System.ComponentModel;
using System.Collections.Generic;
using System.Net.Sockets;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace LabCompute.Desktop {
    sealed class SshWorkspace : IDisposable {
        public sealed class Profile {
            public string host {get;set;}
            public string user {get;set;}
            public int port {get;set;}
            public int localPort {get;set;}
            public int remotePort {get;set;}
            public string identityFile {get;set;}
            public string configFile {get;set;}
            public string label {get;set;}
        }

        readonly Profile profile;
        readonly Invitation invite;
        public bool Imported {get{return invite!=null;}}
        readonly ISynchronizeInvoke ui;
        Process tunnel;
        readonly Dictionary<string,SshWorkspace> notebooks=new Dictionary<string,SshWorkspace>();
        readonly string notebookSocket;
        SshWorkspace(Profile source, ISynchronizeInvoke ui, int port, string socket) {
            this.ui=ui;notebookSocket=socket;
            profile=new Profile {host=source.host,user=source.user,port=source.port,localPort=port,remotePort=source.remotePort,
                                 configFile=source.configFile,identityFile=source.identityFile,label=source.label};
        }
        public async Task<int> NotebookPort(string socket) {
            if(invite!=null){if(!IsReady())throw new IOException("SSH 已断开。");return invite.Listen(socket);}
            if(!IsReady() || !Regex.IsMatch(socket??"", @"\A/run/(?:user/[0-9]{1,10}|labcompute-ide)/lc-ide-[0-9a-f]{32}\.sock\z"))
                throw new IOException("无效的项目会话地址。");
            SshWorkspace child;
            if(notebooks.TryGetValue(socket,out child) && child.IsReady())return child.profile.localPort;
            if(child!=null)child.Dispose();
            var listener=new TcpListener(IPAddress.Loopback,0);listener.Start();
            int port=((IPEndPoint)listener.LocalEndpoint).Port;listener.Stop();
            child=new SshWorkspace(profile,ui,port,socket);
            notebooks[socket]=child;
            try {await child.Connect(); return port;}
            catch {child.Dispose();SshWorkspace current;if(notebooks.TryGetValue(socket,out current)&&current==child)notebooks.Remove(socket);throw;}
        }
        bool disposed;
        public event Action Disconnected;

        public SshWorkspace(string path, ISynchronizeInvoke ui) {
            this.ui=ui;
            if(String.Equals(Path.GetExtension(path),".labconnect",StringComparison.OrdinalIgnoreCase)){
                invite=new Invitation(path);
                invite.Disconnected+=()=>{if(!disposed&&Disconnected!=null)ui.BeginInvoke(Disconnected,new object[0]);};
                return;
            }
            profile=new JavaScriptSerializer().Deserialize<Profile>(File.ReadAllText(path));
            Validate(profile);
        }
        public SshWorkspace(Profile profile,ISynchronizeInvoke ui){
            Validate(profile);this.profile=profile;this.ui=ui;
        }
        internal static void Validate(Profile profile){
            if(profile==null || !Regex.IsMatch(profile.host??"", @"\A[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}\z") ||
                !Regex.IsMatch(profile.user??"", @"\A[a-zA-Z0-9_][a-zA-Z0-9._-]{0,63}\z") ||
                !Port(profile.port) || !Port(profile.localPort) || !Port(profile.remotePort) ||
                !LocalFile(profile.configFile) || !LocalFile(profile.identityFile))
                throw new InvalidDataException("SSH 配置无效，请检查服务器、端口、身份文件和配置文件。");
            if(String.IsNullOrWhiteSpace(profile.label)) profile.label=profile.host;
            if(profile.label.Length>100 || Regex.IsMatch(profile.label,@"[\x00-\x1f\x7f]"))
                throw new InvalidDataException("服务器名称无效。");
        }
        static bool Port(int n) { return n>=1 && n<=65535; }
        static bool LocalFile(string path) {
            return !String.IsNullOrWhiteSpace(path) && Regex.IsMatch(path,@"\A[A-Za-z]:[\\/]") &&
                path.IndexOfAny(new[]{'"','\r','\n'})<0 && File.Exists(path);
        }
        public string Name { get { return Imported?"LabCompute 工作区":profile.label; } }
        public string Destination { get { return Imported?"邀请连接":profile.user+"@"+profile.host+":"+profile.port; } }
        public Uri Endpoint { get { return new Uri("http://127.0.0.1:"+(Imported?invite.Port:profile.localPort)+"/"); } }
        public string ProfileId {
            get {
                if(Imported)return invite.Id;
                string id=profile.user+"@"+profile.host.ToLowerInvariant()+":"+profile.port+"/"+profile.remotePort;
                using(var hash=SHA256.Create()) return BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(id))).Replace("-","");
            }
        }

        // IPv4 TCP_TABLE_OWNER_PID_LISTENER. A health response alone cannot identify the SSH listener.
        [DllImport("iphlpapi.dll")]
        static extern int GetExtendedTcpTable([Out] byte[] table, ref int length, bool order, int family, int kind, uint reserved);
        int ListenerOwner() {
            byte[] table=null;
            int length=0;
            for(int retry=0;retry<4;retry++) {
                int rc=GetExtendedTcpTable(table,ref length,false,2,3,0);
                if(rc==122) { table=new byte[length];continue; }
                if(rc!=0 || table==null) throw new IOException("无法核对本机 SSH 端口的归属。");
                int rows=BitConverter.ToInt32(table,0);
                for(int i=0;i<rows;i++) {
                    int row=4+i*24;
                    int port=(table[row+8]<<8)|table[row+9];
                    uint addr=BitConverter.ToUInt32(table,row+4);
                    if(port==profile.localPort && (addr==0 || addr==0x0100007f))
                        return BitConverter.ToInt32(table,row+20);
                }
                return 0;
            }
            throw new IOException("本机端口状态正在变化，请重试。");
        }
        public bool IsReady() {
            if(Imported)return invite.Ready;
            return tunnel!=null && !tunnel.HasExited && ListenerOwner()==tunnel.Id;
        }
        public async Task Connect() {
            if(disposed) throw new ObjectDisposedException("SSH");
            if(Imported){await invite.Connect();return;}
            if(IsReady()) return;
            Stop();
            if(ListenerOwner()!=0)
                throw new IOException("本机端口 "+profile.localPort+" 已被占用。请检查是否已打开另一个工作台。");
            var info=new ProcessStartInfo {
                FileName=Path.Combine(Environment.SystemDirectory,"OpenSSH","ssh.exe"),
                UseShellExecute=false,CreateNoWindow=true,
                Arguments="-N -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes "+
                    "-o ExitOnForwardFailure=yes -o ConnectTimeout=10 -o ServerAliveInterval=10 -o ServerAliveCountMax=2 "+
                    "-o ForwardAgent=no -o PermitLocalCommand=no -o ControlMaster=no -o ControlPath=none "+
                    "-F \""+profile.configFile+"\" -i \""+profile.identityFile+"\" -p "+profile.port+
                    " -L 127.0.0.1:"+profile.localPort+":"+(notebookSocket??("127.0.0.1:"+profile.remotePort))+" "+profile.user+"@"+profile.host
            };
            var child=new Process {StartInfo=info,SynchronizingObject=ui};
            child.Exited+=(s,e)=>{
                if(child==tunnel && !disposed && Disconnected!=null) Disconnected();
            };
            try {
                child.Start();
                tunnel=child;
                child.EnableRaisingEvents=true;
                var elapsed=Stopwatch.StartNew();
                while(!disposed && child==tunnel && !child.HasExited && elapsed.ElapsedMilliseconds<13000) {
                    if(IsReady()) return;
                    await Task.Delay(120);
                }
                throw new IOException("SSH 未能建立转发，请检查服务器连接、主机指纹和已授权的身份文件。");
            } catch {
                if(child==tunnel) Stop(); else child.Dispose();
                throw;
            }
        }
        public void CloseNotebooks(){
            if(Imported)invite.CloseNotebooks();
            foreach(var notebook in notebooks.Values)notebook.Dispose();
            notebooks.Clear();
        }
        public void Stop() {
            if(Imported){invite.Stop();return;}
            CloseNotebooks();
            var child=tunnel;
            tunnel=null;
            if(child==null) return;
            try {
                if(!child.HasExited) child.Kill();
            } catch(InvalidOperationException) { }
            finally { child.Dispose(); }
        }
        public void Dispose() { disposed=true;Stop(); }
    }
}
