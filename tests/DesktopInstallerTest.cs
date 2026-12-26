using System;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using LabCompute.Desktop;

// Exercise the real side-by-side replacement and shortcut transaction with dummy
// test binaries and private directories only. Installer.Main is never invoked.
[assembly: AssemblyVersion("1.0.0.0")]
static class DesktopInstallerTest {
    static MemoryStream Payload(string path,bool valid) {
        var stream=new MemoryStream();
        using(var zip=new ZipArchive(stream,ZipArchiveMode.Create,true)) {
            using(var output=zip.CreateEntry("LabCompute.exe").Open())
            using(var input=File.OpenRead(path))input.CopyTo(output);
            if(valid)zip.CreateEntry("front-end.zip");
        }
        stream.Position=0;
        return stream;
    }
    static void Ensure(bool valid,string message) { if(!valid)throw new Exception(message); }
    static string Target(string directory) {
        var type=Type.GetTypeFromProgID("WScript.Shell",true);
        object shell=Activator.CreateInstance(type);
        string path=Path.Combine(directory,"LabCompute 工作台.lnk");
        Ensure(File.Exists(path),"shortcut absent");
        var link=type.InvokeMember("CreateShortcut",BindingFlags.InvokeMethod,null,shell,new object[]{path});
        return (string)link.GetType().InvokeMember("TargetPath",BindingFlags.GetProperty,null,link,null);
    }
    // Optional: exercise two trusted local Setup builds, including the v0.1.13
    // installer which predates assembly versioning. Never call Setup.Main.
    static string Unpack(Assembly setup,string root,string data,string desktop,string programs) {
        var method=setup.GetType("Installer",true).GetMethod("Install",BindingFlags.NonPublic|BindingFlags.Static);
        using(var payload=setup.GetManifestResourceStream("workspace.zip")) {
            object[] args={payload,root,data,desktop,programs};
            if(method.GetParameters().Length==7)
                args=new object[]{payload,root,data,desktop,programs,setup.GetName().Version,null};
            return (string)method.Invoke(null,args);
        }
    }
    static void UpgradePackages(string scratch,string previousPath,string currentPath) {
        var previous=Assembly.Load(File.ReadAllBytes(previousPath));
        var current=Assembly.Load(File.ReadAllBytes(currentPath));
        Ensure(previous.GetName().Version<current.GetName().Version,"unexpected setup versions");
        var root=Path.Combine(scratch,"已安装 工作台");
        string data=Path.Combine(scratch,"Data"),desktop=Path.Combine(scratch,"Desktop"),programs=Path.Combine(scratch,"Programs");
        Ensure(Installer.RegisteredRoot(data)==null,"unregistered install detected");
        string old=Unpack(previous,root,data,desktop,programs);
        Ensure(Target(desktop)==old && Target(programs)==old,"missing previous shortcut");
        var profile=Path.Combine(data,"server.txt");
        File.WriteAllText(profile,"https://test.invalid/");
        var registered=Installer.RegisteredRoot(data);
        Ensure(registered==root,"previous installation not detected");
        string next=Unpack(current,registered,data,desktop,programs);
        Ensure(next!=old && File.Exists(old) && File.Exists(next),"side-by-side app missing");
        Ensure(Target(desktop)==next && Target(programs)==next,"existing shortcuts not upgraded");
        Ensure(AssemblyName.GetAssemblyName(next).Version==current.GetName().Version,"wrong desktop version");
        Ensure(File.ReadAllText(profile)=="https://test.invalid/","user configuration lost");
        using(var web=ZipFile.OpenRead(Path.Combine(Path.GetDirectoryName(next),"front-end.zip")))
            Ensure(web.GetEntry("live-updates.js")!=null,"upgraded client missing update page");
        // Reproduce a path where staging the long, duplicated NuGet metadata
        // filenames in the old package exceeded MAX_PATH.
        string deep=Path.Combine(scratch,new string('x',Math.Max(1,119-scratch.Length)));
        string custom=Unpack(current,deep,data,desktop,programs);
        Ensure(File.Exists(custom) && Target(desktop)==custom && File.Exists(next),"nested installation path");
        Console.WriteLine("PASS previous packaged Setup to v"+current.GetName().Version.ToString(3)+": retained profile, install root, shortcuts, and update page");
    }
    [STAThread] static void Main(string[] args) {
        string scratch=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"InstallerFixture");
        if(args.Length==2)UpgradePackages(Path.Combine(scratch,"v"),args[0],args[1]);
        using(var gate=new Mutex(false)){
            Ensure(Installer.TryAcquire(gate),"idle workspace should permit installation");
            try {
                Ensure(!Task.Run(()=>Installer.TryAcquire(gate)).Result,"manual install while app is running");
            } finally {gate.ReleaseMutex();}
        }
        string root=Path.Combine(scratch,"自选 目录"),data=Path.Combine(scratch,"Data");
        string desktop=Path.Combine(scratch,"Desktop"),programs=Path.Combine(scratch,"Programs");
        string settings=Path.Combine(data,"connection.json");
        string original,updated;
        string old=Assembly.GetExecutingAssembly().Location;
        string next=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"InstallerStub.exe");
        var v1=new Version(1,0,0,0);
        var v2=new Version(10,0,0,0);
        using(var payload=Payload(old,true))original=Installer.Install(payload,root,data,desktop,programs,v1);
        File.WriteAllText(settings,"existing-settings");
        try {
            using(var payload=Payload(old,true))Installer.Install(payload,root,data,desktop,programs,v2);
            throw new Exception("payload metadata mismatch should have failed");
        } catch(InvalidDataException) {}
        try {
            using(var payload=Payload(next,true))Installer.Install(payload,root,data,desktop,programs,v2,
                target=>{throw new InvalidOperationException("simulated launch failure");});
            throw new Exception("launch failure not reported");
        } catch(InvalidOperationException) {}
        Ensure(Target(desktop)==original && Target(programs)==original,"failed rollback");
        using(var payload=Payload(next,true))updated=Installer.Install(payload,root,data,desktop,programs,v2);
        Ensure(updated!=original && AssemblyName.GetAssemblyName(updated).Version==v2,"wrong replacement");
        try {
            using(var payload=Payload(old,true))Installer.Install(payload,root,data,desktop,programs,v1);
            throw new Exception("downgrade should have failed");
        } catch(InvalidDataException) {}
        try {
            using(var payload=Payload(next,false))Installer.Install(payload,root,data,desktop,programs,v2);
            throw new Exception("invalid release should have failed");
        } catch(InvalidDataException) {}
        Ensure(InstallLocations.Read(data)[0]==root,"changed installation root");
        Ensure(File.ReadAllText(settings)=="existing-settings" && AssemblyName.GetAssemblyName(original).Version==v1,"lost old configuration or payload");
        Ensure(Target(desktop)==updated && Target(programs)==updated,"failed shortcut transaction");
        Console.WriteLine("PASS isolated installer: custom path, settings, shortcuts, old payload, rollback, version mismatch and downgrade");
    }
}
