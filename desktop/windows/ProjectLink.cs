using System;
using System.IO;
using System.Collections.Generic;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace LabCompute.Desktop {
    // A lease exists only while its owner's control socket is connected.
    internal sealed class ProjectLink : IDisposable {
        readonly CancellationTokenSource lifetime=new CancellationTokenSource();
        readonly HashSet<TcpClient> clients=new HashSet<TcpClient>();
        readonly NetworkOptions options;
        readonly int port;
        readonly string token;
        string lease;
        TcpListener listener;
        ClientWebSocket control;
        bool closed;
        public bool Ready {get{return !closed && control!=null && control.State==WebSocketState.Open && lease!=null;}}
        public ProjectLink(int port,string token,NetworkOptions options){this.port=port;this.token=token;this.options=options;}

        async Task<ClientWebSocket> Socket(string path,CancellationToken ct){
            var ws=new ClientWebSocket();
            try{
                ws.Options.Proxy=null;
                ws.Options.SetRequestHeader("Authorization","token "+token);
                if(lease!=null)ws.Options.SetRequestHeader("X-LabCompute-Link",lease);
                using(var timeout=CancellationTokenSource.CreateLinkedTokenSource(ct)){
                    timeout.CancelAfter(7000);
                    await ws.ConnectAsync(new Uri("ws://127.0.0.1:"+port+"/labcompute/link/"+path),timeout.Token);
                }
                return ws;
            }catch{ws.Dispose();throw;}
        }
        static async Task<string> Text(ClientWebSocket ws,CancellationToken ct){
            var data=new byte[128];
            var result=await ws.ReceiveAsync(new ArraySegment<byte>(data),ct);
            if(result.MessageType!=WebSocketMessageType.Text||!result.EndOfMessage)
                throw new IOException("项目通道未就绪。请检查项目代理端口是否已被占用，或是否已有其他客户端在使用本会话。");
            return Encoding.ASCII.GetString(data,0,result.Count);
        }
        public async Task Start(){
            var ct=lifetime.Token;
            try{
                if(options.Reverse){
                    using(var test=new TcpClient(AddressFamily.InterNetwork)){
                        var probe=test.ConnectAsync(IPAddress.Loopback,options.ProxyPort);
                        if(await Task.WhenAny(probe,Task.Delay(2500,ct))!=probe)
                            throw new IOException("本机代理连接超时，请检查代理软件和端口。");
                        try{await probe;}catch(SocketException){throw new IOException("本机代理端口未监听，请启动代理或选择普通连接。");}
                    }
                }
                if(options.Forward){
                    listener=new TcpListener(IPAddress.Loopback,options.BrowserPort);
                    listener.ExclusiveAddressUse=true;
                    try{listener.Start();}catch(SocketException){throw new IOException("本机浏览器端口已被占用，请在连接模式中更换端口。");}
                }
                control=await Socket("control?mode="+options.Mode+"&service="+options.ServicePort+
                    "&listen="+options.ProjectPort+"&protocol="+options.Protocol,ct);
                using(var timeout=CancellationTokenSource.CreateLinkedTokenSource(ct)){
                    timeout.CancelAfter(6000);lease=await Text(control,timeout.Token);
                }
                if(!Regex.IsMatch(lease,@"\A[a-f0-9]{48}\z"))throw new IOException("项目连接验证失败。");
                if(options.Forward)Accept(ct);
                Listen(ct);
            }catch{Dispose();throw;}
        }
        async void Listen(CancellationToken ct){
            try{
                while(!ct.IsCancellationRequested){
                    string id=await Text(control,ct);
                    if(!options.Reverse||!Regex.IsMatch(id,@"\A[a-f0-9]{32}\z"))break;
                    Serve(new TcpClient(AddressFamily.InterNetwork),id,ct);
                }
            }catch(Exception){}finally{Dispose();}
        }
        async void Accept(CancellationToken ct){
            try{while(!ct.IsCancellationRequested)Serve(await listener.AcceptTcpClientAsync(),null,ct);}
            catch(Exception){Dispose();}
        }
        async void Serve(TcpClient tcp,string id,CancellationToken ct){
            lock(clients){if(closed||clients.Count>=64){tcp.Close();return;}clients.Add(tcp);}
            using(var stop=CancellationTokenSource.CreateLinkedTokenSource(ct)){
                try{
                    if(id!=null)await tcp.ConnectAsync(IPAddress.Loopback,options.ProxyPort);
                    using(var ws=await Socket(id==null?"service":"proxy?id="+id,stop.Token)){
                        var io=tcp.GetStream();
                        var up=Upload(io,ws,stop.Token);
                        var down=Download(ws,io,stop.Token);
                        await Task.WhenAny(up,down);
                        stop.Cancel();tcp.Close();ws.Abort();
                        await Task.WhenAll(up,down);
                    }
                }catch(Exception){}finally{lock(clients){clients.Remove(tcp);}tcp.Close();}
            }
        }
        static async Task Upload(NetworkStream input,ClientWebSocket ws,CancellationToken ct){
            var buffer=new byte[32768];int size;
            while((size=await input.ReadAsync(buffer,0,buffer.Length,ct))>0)
                await ws.SendAsync(new ArraySegment<byte>(buffer,0,size),WebSocketMessageType.Binary,true,ct);
        }
        static async Task Download(ClientWebSocket ws,NetworkStream output,CancellationToken ct){
            var buffer=new byte[32768];
            while(!ct.IsCancellationRequested){
                var data=await ws.ReceiveAsync(new ArraySegment<byte>(buffer),ct);
                if(data.MessageType!=WebSocketMessageType.Binary)return;
                await output.WriteAsync(buffer,0,data.Count,ct);
            }
        }
        public void Dispose(){
            lock(clients){
                if(closed)return;
                closed=true;
                foreach(var client in clients)client.Close();
            }
            lifetime.Cancel();
            if(listener!=null)listener.Stop();
            if(control!=null){control.Abort();control.Dispose();}
        }
    }
}
