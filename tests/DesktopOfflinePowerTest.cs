using System;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// Pass a staged LabCompute.exe and an isolated output directory. No live SSH or BMC.
class DesktopOfflinePowerTest {
    const BindingFlags Private=BindingFlags.Instance|BindingFlags.NonPublic;
    static void Check(bool ok,string reason){if(!ok)throw new Exception(reason);}
    static bool InputsEnabled(Control parent,bool enabled){
        foreach(Control child in parent.Controls){
            if((child is Button || child is TextBox) && child.Enabled!=enabled)return false;
            if(!InputsEnabled(child,enabled))return false;
        }
        return true;
    }
    static void Capture(Control panel,string file){
        using(var image=new Bitmap(panel.Width,panel.Height)){
            panel.DrawToBitmap(image,panel.ClientRectangle);
            image.Save(file);
        }
    }
    [STAThread] static void Main(string[] args){
        var assembly=Assembly.LoadFrom(Path.GetFullPath(args[0]));
        var type=assembly.GetType("LabCompute.Desktop.Workspace");
        string output=Path.GetFullPath(args[1]),root=Path.Combine(output,Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using(var win=(Form)Activator.CreateInstance(type,true)){
            type.GetField("storage",Private).SetValue(win,root);
            win.StartPosition=FormStartPosition.Manual;
            win.Location=new Point(-32000,-32000);
            win.ShowInTaskbar=false;win.ClientSize=new Size(720,540);
            win.Show();Application.DoEvents();
            var panel=(Panel)type.GetField("connect",Private).GetValue(win);
            var wake=(Button)type.GetField("wake",Private).GetValue(win);
            var enter=(Button)type.GetField("enter",Private).GetValue(win);
            var note=(Label)type.GetField("note",Private).GetValue(win);
            Check(!wake.Visible,"unbound workspace exposed wake");

            // Dispose before invoking OpenServer, so Connect fails before starting ssh.exe.
            var json=new JavaScriptSerializer();
            string profile=Path.Combine(root,"fixture.json"),dummy=Path.Combine(root,"empty.conf");
            File.WriteAllText(dummy,"");
            File.WriteAllText(profile,json.Serialize(new{host="test.invalid",user="fixture",port=22,
                localPort=18750,remotePort=18748,configFile=dummy,identityFile=dummy,label="QA"}));
            var ssh=(IDisposable)Activator.CreateInstance(assembly.GetType("LabCompute.Desktop.SshWorkspace"),profile,win);
            ssh.Dispose();
            type.GetField("sshProfilePath",Private).SetValue(win,profile);
            type.GetMethod("PrepareSsh",Private).Invoke(win,new object[]{ssh});
            string path=(string)type.GetMethod("PowerPath",Private).Invoke(win,new object[]{null});
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            // Invalid system path stops the idle click before any Windows credential lookup.
            File.WriteAllText(path,json.Serialize(new{Enabled=true,QuickPower=true,Owner="fixture",Address="https://bmc.invalid/"}));
            type.GetMethod("RefreshWake",Private).Invoke(win,null);
            Check(wake.Visible && wake.Enabled && wake.Text=="一键开机","bound wake missing");

            int clicks=0;bool blocked=false,busy=false;
            wake.Click+=(s,e)=>clicks++;
            note.TextChanged+=(s,e)=>{
                if(note.Text.StartsWith("正在核对机箱状态")){
                    busy=note.Enabled && InputsEnabled(panel,false);
                    wake.PerformClick();
                    Capture(panel,Path.Combine(output,"wake-pending.png"));
                }
                if(!note.Text.StartsWith("正在连接"))return;
                blocked=!enter.Enabled && wake.Visible && !wake.Enabled &&
                    wake.Text.Contains("连接中") && note.Text.Contains("一键开机");
                wake.PerformClick();wake.PerformClick();
                Capture(panel,Path.Combine(output,"wake-connecting.png"));
            };
            ((Task)type.GetMethod("OpenServer",Private).Invoke(win,null)).GetAwaiter().GetResult();
            Application.DoEvents();
            Check(blocked && clicks==0,"connecting accepted a click or lacked feedback");
            Check(note.Text.StartsWith("连接失败") && enter.Enabled && wake.Enabled && wake.Text=="一键开机",
                  "connection failure did not restore controls, or queued a power action");
            Capture(panel,Path.Combine(output,"wake-ready.png"));
            wake.PerformClick();
            Check(busy && clicks==1 && note.Text.Contains("Redfish") && InputsEnabled(panel,true),
                  "fresh click did not validate the binding and restore controls");
            File.WriteAllText(path,"{}");
            wake.PerformClick();
            Check(!wake.Visible && note.Text.Contains("未发送开机请求"),"stale binding failed silently");
            // A delayed SSH close must not erase the terminal BMC result. An
            // additional disconnect callback must not cancel a detached poll.
            var disconnect=type.GetMethod("SshDisconnected",Private);
            var origin=type.GetField("server",Private);
            origin.SetValue(win,new Uri("http://127.0.0.1:18750/"));
            type.GetField("quickBinding",Private).SetValue(win,"fixture");
            type.GetField("quickPhase",Private).SetValue(win,"confirmed-off");
            type.GetField("offHintUntil",Private).SetValue(win,DateTime.UtcNow.AddSeconds(20));
            disconnect.Invoke(win,null);
            Check(note.Text.Contains("已确认机箱关机"),"SSH overwrote confirmed power off");
            using(var poll=new CancellationTokenSource()){
                origin.SetValue(win,new Uri("http://127.0.0.1:18750/"));
                type.GetField("quickRequest",Private).SetValue(win,poll);
                type.GetField("shutdownCheck",Private).SetValue(win,poll);
                disconnect.Invoke(win,null);
                disconnect.Invoke(win,null);
                Check(!poll.IsCancellationRequested && note.Text.Contains("正在通过 BMC") &&
                      type.GetField("quickRequest",Private).GetValue(win)==null,"lost BMC check after disconnect");
                type.GetMethod("CancelShutdownCheck",Private).Invoke(win,null);
                Check(poll.IsCancellationRequested,"detached poll survived cancellation");
            }
            win.Close();
        }
        Console.WriteLine("PASS offline wake busy feedback, no queued clicks, recovery and stale binding");
    }
}
