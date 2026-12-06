using System;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Reflection;
using System.Windows.Forms;
using System.Web.Script.Serialization;

class DesktopNetworkOnboardingTest {
    static IEnumerable<Control> ControlsOf(Control c){foreach(Control x in c.Controls){yield return x;foreach(var n in ControlsOf(x))yield return n;}}
    [STAThread] static int Main(string[] args){
        string temp=Path.Combine(Path.GetFullPath(args[1]),Guid.NewGuid().ToString("N"));Directory.CreateDirectory(temp);
        Form win=null;int result=1;
        try{
            var asm=Assembly.LoadFrom(Path.GetFullPath(args[0]));string dummy=Path.Combine(temp,"test.conf");File.WriteAllText(dummy,"");
            File.WriteAllText(Path.Combine(temp,"ssh-workspace.json"),new JavaScriptSerializer().Serialize(new{host="test.invalid",user="fixture",port=22,localPort=18750,remotePort=18748,configFile=dummy,identityFile=dummy,label="QA"}));
            Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
            win=(Form)Activator.CreateInstance(asm.GetType("LabCompute.Desktop.Workspace"),true);
            win.GetType().GetField("storage",BindingFlags.Instance|BindingFlags.NonPublic).SetValue(win,temp);
            int phase=0,ticks=0;
            var timer=new Timer{Interval=100};
            timer.Tick+=(s,e)=>{try{
                var form=Application.OpenForms.Cast<Form>().FirstOrDefault(f=>f.GetType().Name=="NetworkSettings");
                if(++ticks>100)throw new Exception("Dialog timeout at "+phase+" · "+String.Join(" / ",ControlsOf(win).OfType<Label>().Select(x=>x.Text)));
                if(form!=null){
                    var options=ControlsOf(form).OfType<ComboBox>().First(x=>x.Items.Count==4);
                    var ports=ControlsOf(form).OfType<NumericUpDown>().ToArray();
                    if(phase==0){
                        if(options.SelectedIndex!=0)throw new Exception("Initial mode");
                        for(int i=0;i<4;i++){options.SelectedIndex=i;if(ports.Count(x=>x.Enabled)!=new[]{0,2,2,4}[i])throw new Exception("Mode field state");}
                        using(var image=new Bitmap(form.Width,form.Height)){form.DrawToBitmap(image,new Rectangle(Point.Empty,form.Size));image.Save(Path.Combine(args[1],"connection-modes.png"));}
                        phase=1;ControlsOf(form).OfType<Button>().Single(x=>x.Text=="取消").PerformClick();
                    }else if(phase==2){options.SelectedIndex=1;phase=3;ControlsOf(form).OfType<Button>().Single(x=>x.Text=="保存").PerformClick();}
                    else if(phase==4){
                        if(options.SelectedIndex!=1)throw new Exception("Mode did not persist");
                        phase=5;ControlsOf(form).OfType<Button>().Single(x=>x.Text=="取消").PerformClick();
                    }
                }else if(phase==1||phase==3){
                    phase++;win.BeginInvoke(new Action(()=>ControlsOf(win).OfType<Button>().Single(x=>x.Text=="SSH 连接模式…").PerformClick()));
                }else if(phase==5){result=0;timer.Stop();win.Close();}
            }catch(Exception ex){Console.Error.WriteLine(ex.Message);timer.Stop();foreach(var f in Application.OpenForms.Cast<Form>().ToArray().Reverse())f.Close();}};
            timer.Start();Application.Run(win);timer.Dispose();
            if(result==0)Console.WriteLine("PASS first SSH launch, four mode states, cancellation and saved settings on reopen");
        }finally{if(win!=null)win.Dispose();Directory.Delete(temp,true);}
        return result;
    }
}
