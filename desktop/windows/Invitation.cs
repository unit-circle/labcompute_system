using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Renci.SshNet;

namespace LabCompute.Desktop {
    sealed class Invitation : IDisposable {
        public sealed class Header {
            public string host {get;set;}
            public string user {get;set;}
            public int port {get;set;}
            public string hostkey {get;set;}
            public string seed {get;set;}
            public string permit {get;set;}
            public string @public {get;set;}
        }
        readonly Header header;
        readonly byte[] pinned;
        readonly Dictionary<string,TcpListener> listeners=new Dictionary<string,TcpListener>();
        readonly Dictionary<TcpClient,string> peers=new Dictionary<TcpClient,string>();
        readonly SemaphoreSlim channels=new SemaphoreSlim(8);
        SshClient client;
        PrivateKeyFile key;
        CancellationTokenSource stop;
        public string Id {get;private set;}
        public int Port {get;private set;}
        public bool Ready {get{return client!=null&&client.IsConnected&&Port!=0;}}
        public event Action Disconnected;

        public Invitation(string path){
            if(new FileInfo(path).Length>16384)throw new InvalidDataException("连接文件过大。");
            var lines=File.ReadAllLines(path);
            if(lines.Length!=2 || lines[0]!="LabCompute Connect\u0001")throw new InvalidDataException("无法识别该连接文件。");
            header=new JavaScriptSerializer().Deserialize<Header>(Encoding.UTF8.GetString(Convert.FromBase64String(lines[1])));
            if(header==null||!Regex.IsMatch(header.host??"",@"\A[a-zA-Z0-9][a-zA-Z0-9.:\-]{0,252}\z")||
                !Regex.IsMatch(header.user??"",@"\A[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}\z")||header.port<1||header.port>65535||
                !Regex.IsMatch(header.permit??"",@"\A[a-zA-Z0-9_-]{32,4096}\z")||Decode(header.seed).Length!=32)
                throw new InvalidDataException("连接文件损坏。");
            pinned=Convert.FromBase64String(header.hostkey);
            using(var sha=SHA256.Create())Id=BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(header.permit))).Replace("-","");
        }
        static byte[] Decode(string value){
            string s=value.Replace('-','+').Replace('_','/');
            return Convert.FromBase64String(s.PadRight((s.Length+3)/4*4,'='));
        }
        PrivateKeyFile Identity(){
            using(var hmac=new HMACSHA256(Decode(header.seed))){
                var seed=hmac.ComputeHash(Encoding.ASCII.GetBytes("LabCompute relay identity v1"));
                var wire=Convert.FromBase64String(header.@public);
                if(wire.Length!=51)throw new InvalidDataException("Invalid invitation identity");
                var secret=seed.Concat(wire.Skip(19)).ToArray();
                try{return new PrivateKeyFile(new Renci.SshNet.Security.ED25519Key(secret));}
                finally{Array.Clear(seed,0,seed.Length);}

            }
        }
        public async Task Connect(){
            if(Ready)return;
            Stop();
            key=Identity();
            if(!key.HostKeyAlgorithms.Any(a=>Convert.ToBase64String(a.Data)==header.@public))throw new InvalidDataException("邀请身份校验失败。");
            var conn=new ConnectionInfo(header.host,header.port,header.user,new PrivateKeyAuthenticationMethod(header.user,key));
            conn.Timeout=TimeSpan.FromSeconds(12);
            // Negotiate the exact host-key algorithm whose public key the issuer pinned.
            foreach(var algorithm in conn.HostKeyAlgorithms.Keys.Where(a=>a!="ssh-ed25519").ToArray())
                conn.HostKeyAlgorithms.Remove(algorithm);
            var session=new SshClient(conn);
            client=session;stop=new CancellationTokenSource();
            session.HostKeyReceived+=(s,e)=>e.CanTrust=pinned.SequenceEqual(e.HostKey);
            session.ErrorOccurred+=(s,e)=>{var cb=Disconnected;if(cb!=null&&client==session)cb();};
            try{
                await Task.Run(()=>session.Connect());
                if(client!=session)throw new IOException("连接已关闭。");
                Port=Listen("");
            }catch{Stop();throw;}
        }
        public int Listen(string socket){
            if(socket!=""&&!Regex.IsMatch(socket,@"\A/run/(?:user/[0-9]{1,10}|labcompute-ide)/lc-ide-[0-9a-f]{32}\.sock\z"))throw new IOException("无效的项目会话。");
            TcpListener listener;
            if(!listeners.TryGetValue(socket,out listener)){
                listener=new TcpListener(IPAddress.Loopback,0);listener.Start();listeners.Add(socket,listener);
                Accept(listener,socket,client,stop.Token);
            }
            return ((IPEndPoint)listener.LocalEndpoint).Port;
        }
        async void Accept(TcpListener listener,string socket,SshClient session,CancellationToken token){
            try{
                while(!token.IsCancellationRequested){
                    var peer=await listener.AcceptTcpClientAsync().ConfigureAwait(false);
                    lock(peers){if(token.IsCancellationRequested){peer.Close();return;}peers.Add(peer,socket);}
                    Bridge(peer,socket,session,token);
                }
            }catch(ObjectDisposedException){}catch(SocketException){}
        }
        async void Bridge(TcpClient peer,string socket,SshClient session,CancellationToken token){
            bool entered=false;
            try{
                await channels.WaitAsync(token).ConfigureAwait(false);entered=true;
                string command=(socket==""?"portal ":"notebook ")+header.permit+(socket==""?"":" "+socket);
                using(var cmd=session.CreateCommand(command))
                using(var net=peer.GetStream()){
                    Task running=cmd.ExecuteAsync(token);
                    using(var stdin=cmd.CreateInputStream()){
                        var outgoing=net.CopyToAsync(stdin);
                        var incoming=cmd.OutputStream.CopyToAsync(net);
                        var first=await Task.WhenAny(outgoing,incoming).ConfigureAwait(false);
                        await first.ConfigureAwait(false);
                        if(first==outgoing){stdin.Close();await incoming.ConfigureAwait(false);}
                        peer.Close();
                        try{await outgoing.ConfigureAwait(false);}catch(IOException){}
                        await running.ConfigureAwait(false);
                    }
                }
            }catch(Exception){/* The local HTTP client observes the interrupted connection. */}
            finally{peer.Close();lock(peers)peers.Remove(peer);if(entered)channels.Release();}
        }
        public void CloseNotebooks(){
            foreach(string name in listeners.Keys.Where(k=>k!="").ToArray()){listeners[name].Stop();listeners.Remove(name);}
            lock(peers){foreach(var peer in peers.Where(pair=>pair.Value!="").ToArray())peer.Key.Close();}
        }
        public void Stop(){
            Port=0;var previous=client;client=null;
            foreach(var l in listeners.Values)l.Stop();listeners.Clear();
            if(stop!=null){stop.Cancel();stop.Dispose();stop=null;}
            lock(peers){foreach(var peer in peers.Keys)peer.Close();}
            if(previous!=null)previous.Dispose();
            if(key!=null){key.Dispose();key=null;}
        }
        public void Dispose(){Stop();}
    }
}
