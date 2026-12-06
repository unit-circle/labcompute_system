using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.ComponentModel;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using LabCompute.Desktop;
class ProjectLinkWindowTest {
    public sealed class Options {public string socket{get;set;} public string token{get;set;}}
    [STAThread] static int Main(string[] args){
        var window=new Form{ShowInTaskbar=false,Opacity=0};int code=1;
        window.Shown+=async(s,e)=>{
            try{
                var serial=new JavaScriptSerializer();
                var profile=serial.Deserialize<SshWorkspace.Profile>(File.ReadAllText(args[0]));
                var probe=new TcpListener(IPAddress.Loopback,0);probe.Start();
                profile.localPort=((IPEndPoint)probe.LocalEndpoint).Port;probe.Stop();
                using(var ssh=new SshWorkspace(profile,window)){
                    await ssh.Connect();
                    var session=serial.Deserialize<Options>(await Console.In.ReadLineAsync());
                    var port=await ssh.NotebookPort(session.socket);Console.WriteLine(port);
                    ProjectLink link=null;
                    try{
                        string line;
                        while((line=await Task.Run(()=>Console.ReadLine()))!=null&&line!="END"){
                            if(link!=null){link.Dispose();link=null;}
                            var settings=serial.Deserialize<NetworkOptions>(line);
                            settings.Validate();
                            try{
                                if(settings.Mode!="direct"){
                                    link=new ProjectLink(port,session.token,settings);await link.Start();
                                }
                                Console.WriteLine("READY");
                            }catch(Exception ex){Console.WriteLine("FAILED "+ex.GetBaseException().GetType().Name);}
                        }
                    }finally{if(link!=null)link.Dispose();}
                }
                code=0;
            }catch(Exception ex){Console.Error.WriteLine(ex.GetBaseException().GetType().Name);}
            finally{window.Close();}
        };
        Application.Run(window);return code;
    }
}
