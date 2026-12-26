using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using LabCompute.Desktop;

// Match the workspace runtime, including modern .NET path handling for
// side-by-side staging under custom installation folders.
[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")]

static class Installer {
    [STAThread] static int Main(string[] args) {
        Application.EnableVisualStyles();
        bool update=args.Length==2 && args[0]=="--update-from";
        bool quiet=update || Array.IndexOf(args,"--quiet")>=0;
        try {
            string data=InstallLocations.UserData;
            string destination=update ? RunningInstallation(data,args[1]) : ReadDestination(args) ?? InstallLocations.Read(data)[0];
            if(!quiet) {
                destination=ChooseDestination(destination,RegisteredRoot(data));
                if(destination==null) return 0;
            }
            string exe;
            using(var identity=WindowsIdentity.GetCurrent())
            using(var workspace=update ? null : new Mutex(false,InstallLocations.WorkspaceMutexPrefix+identity.User.Value))
            using(var gate=new Mutex(false,@"Local\LabCompute.Installer."+identity.User.Value)) {
                if(!TryAcquire(gate)) throw new IOException("另一个 LabCompute 安装程序正在运行。");
                bool holdingWorkspace=false;
                try {
                    // Only an in-app update has a live parent waiting for a verified handoff.
                    // A manual launch must not just focus the existing, outdated window.
                    if(workspace!=null) {
                        while(!TryAcquire(workspace)) {
                            if(quiet)throw new IOException("请先退出正在运行的工作台。");
                            if(MessageBox.Show("请保存工作并退出 LabCompute 工作台，然后点击“重试”。\n\n安装程序不会强制关闭你的窗口。",
                                "请先退出工作台",MessageBoxButtons.RetryCancel,MessageBoxIcon.Information)!=DialogResult.Retry)return 0;
                        }
                        holdingWorkspace=true;
                    }
                    using(var payload=Assembly.GetExecutingAssembly().GetManifestResourceStream("workspace.zip")) {
                        if(payload==null) throw new InvalidDataException("缺少工作台的安装资源。");
                        Action<string> startUpdated=null;
                        if(update)startUpdated=target=>{
                            using(var next=Process.Start(new ProcessStartInfo(target,"--after-update "+args[1]){
                                UseShellExecute=false, WorkingDirectory=Path.GetDirectoryName(target)
                            })) {
                                if(next==null)throw new IOException("无法打开新版工作台。");
                            }
                        };
                        exe=Install(payload,destination,data,
                            Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                            Environment.GetFolderPath(Environment.SpecialFolder.Programs),
                            Assembly.GetExecutingAssembly().GetName().Version,startUpdated);
                    }
                } finally {
                    if(holdingWorkspace)workspace.ReleaseMutex();
                    gate.ReleaseMutex();
                }
            }
            if(!quiet && MessageBox.Show("工作台已安装到 "+destination+"。\n\n现在打开工作台，登录实验室账号？",
                "LabCompute 安装完成",MessageBoxButtons.YesNo,MessageBoxIcon.Information)==DialogResult.Yes) Process.Start(exe);
            return 0;
        } catch(Exception ex) {
            if(!quiet) MessageBox.Show("安装未完成。\n"+ex.Message,"LabCompute 安装",MessageBoxButtons.OK,MessageBoxIcon.Error);
            return 1;
        }
    }

    internal static bool TryAcquire(Mutex gate) {
        try {return gate.WaitOne(0);} catch(AbandonedMutexException) {return true;}
    }

    internal static string RegisteredRoot(string data) {
        if(!File.Exists(InstallLocations.RegistryFile(data)))return null;
        var root=InstallLocations.Read(data)[0];
        return Directory.Exists(root) ? root : null;
    }

    static string RunningInstallation(string data,string id) {
        int pid;
        if(!Int32.TryParse(id,System.Globalization.NumberStyles.None,System.Globalization.CultureInfo.InvariantCulture,out pid) || pid<=0)
            throw new ArgumentException("当前工作台进程无效。");
        using(var parent=Process.GetProcessById(pid))
        using(var self=Process.GetCurrentProcess()) {
            string exe=parent.MainModule.FileName;
            if(parent.SessionId!=self.SessionId || !InstallLocations.ContainsExecutable(InstallLocations.Read(data),exe) ||
                AssemblyName.GetAssemblyName(exe).Version >= Assembly.GetExecutingAssembly().GetName().Version)
                throw new InvalidDataException("仅可更新已安装的旧版本。");
            return new FileInfo(exe).Directory.Parent.FullName;
        }
    }

    internal static string ReadDestination(string[] args) {
        string path=null;
        for(int i=0;i<args.Length;i++) {
            if(args[i]=="--quiet") continue;
            if(args[i]!="--install-dir" || path!=null || i+1>=args.Length)
                throw new ArgumentException("用法：LabCompute-Setup-x64.exe [--quiet] [--install-dir 安装目录]");
            path=InstallLocations.Normalize(args[++i]);
        }
        return path;
    }

    static string ChooseDestination(string current,string registered) {
        using(var form=new Form())
        using(var choose=new FolderBrowserDialog()) {
            form.BackColor=Color.White;
            form.ForeColor=Color.FromArgb(20,36,51);
            form.StartPosition=FormStartPosition.CenterScreen;
            form.FormBorderStyle=FormBorderStyle.FixedDialog;
            form.MaximizeBox=false; form.MinimizeBox=false;
            form.Font=new Font("Microsoft YaHei UI",10);
            form.AutoScaleMode=AutoScaleMode.Dpi; form.ClientSize=new Size(600,250);
            var heading=new Label {AutoSize=true, Location=new Point(22,18),
                Font=new Font(form.Font.FontFamily,18,FontStyle.Bold)};
            var label=new Label {Text="安装位置",AutoSize=true,Location=new Point(24,73),Font=new Font(form.Font,FontStyle.Bold)};
            var path=new TextBox {Text=current,Location=new Point(24,102),Width=448};
            var browse=new Button {Text="浏览…",Location=new Point(482,99),Size=new Size(92,33)};
            choose.Description="选择 LabCompute 工作台的安装目录";
            browse.Click+=(s,e)=>{
                if(Directory.Exists(path.Text)) choose.SelectedPath=path.Text;
                if(choose.ShowDialog(form)==DialogResult.OK) path.Text=InstallLocations.Normalize(choose.SelectedPath);
            };
            var note=new Label {AutoSize=true,Location=new Point(23,146)};
            var cancel=new Button {Text="取消",Location=new Point(369,194),Size=new Size(94,36),DialogResult=DialogResult.Cancel};
            var install=new Button {Location=new Point(475,194),Size=new Size(100,36),
                FlatStyle=FlatStyle.Flat,BackColor=Color.FromArgb(9,105,78),ForeColor=Color.White,Font=new Font(form.Font,FontStyle.Bold)};
            Action refresh=()=>{
                bool upgrade=registered!=null && String.Equals(path.Text.Trim().TrimEnd('\\','/'),registered,StringComparison.OrdinalIgnoreCase);
                string title=(upgrade ? "升级" : "安装")+" LabCompute 工作台";
                form.Text=title+" · v"+Application.ProductVersion;
                heading.Text=title;
                install.Text=upgrade ? "立即升级" : "安装";
                note.Text=upgrade ? "已找到原安装目录。升级将保留连接和个人设置，以后可在应用内更新。" :
                    "将为当前 Windows 用户创建桌面和开始菜单快捷方式。";
            };
            path.TextChanged+=(s,e)=>refresh();
            refresh();
            install.Click+=(s,e)=>{
                try {path.Text=InstallLocations.Normalize(path.Text);form.DialogResult=DialogResult.OK;}
                catch(Exception ex) {MessageBox.Show(form,ex.Message,"安装位置",MessageBoxButtons.OK,MessageBoxIcon.Warning);path.Focus();}
            };
            form.Controls.AddRange(new Control[]{heading,label,path,browse,note,cancel,install});
            form.AcceptButton=install; form.CancelButton=cancel;
            return form.ShowDialog()==DialogResult.OK ? path.Text : null;
        }
    }

    internal static string Install(Stream payload,string destination,string data,string desktopFolder,string programsFolder,
                                   Version packageVersion,Action<string> startUpdated=null) {
        string root=InstallLocations.Normalize(destination);
        var known=InstallLocations.Read(data);
        string version;
        using(var sha=SHA256.Create()) version=BitConverter.ToString(sha.ComputeHash(payload)).Replace("-","").Substring(0,16);
        payload.Position=0;
        string release=Path.Combine(root,version), exe=Path.Combine(release,"LabCompute.exe");
        var roots=new List<string>{root};
        foreach(string old in known) InstallLocations.Add(roots,old);
        Directory.CreateDirectory(data);
        var updates=new List<PendingFile>();
        try {
            foreach(string folder in new[]{desktopFolder,programsFolder}) {
                Directory.CreateDirectory(folder);
                string shortcut=Path.Combine(folder,"LabCompute 工作台.lnk");
                CheckShortcut(shortcut,known,packageVersion);
                var change=new PendingFile(shortcut);
                updates.Add(change);
                WriteShortcut(change.Temporary,exe);
            }
            var registry=new PendingFile(InstallLocations.RegistryFile(data));
            updates.Add(registry);
            File.WriteAllLines(registry.Temporary,roots,new UTF8Encoding(false));
            ExtractRelease(payload,root,release,packageVersion);
            foreach(var change in updates) change.Commit();
            // A failed process launch rolls back both shortcuts and the root registration.
            if(startUpdated!=null)startUpdated(exe);
        } catch {
            for(int i=updates.Count-1;i>=0;i--) updates[i].Undo();
            throw;
        } finally {
            foreach(var change in updates) change.Clean();
        }
        return exe;
    }

    static void ExtractRelease(Stream payload,string root,string release,Version packageVersion) {
        Directory.CreateDirectory(root);
        string stage=Path.Combine(root,"stage-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(stage);
        var files=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        try {
            using(var zip=new ZipArchive(payload,ZipArchiveMode.Read,true)) {
                foreach(var item in zip.Entries) {
                    if(String.IsNullOrEmpty(item.Name) || item.Name!=item.FullName || item.Name.IndexOfAny(Path.GetInvalidFileNameChars())>=0 ||
                        item.Name.TrimEnd(' ','.')!=item.Name || !files.Add(item.Name))
                        throw new InvalidDataException("安装包中的文件名无效。");
                    item.ExtractToFile(Path.Combine(stage,item.Name));
                }
            }
            if(!files.Contains("LabCompute.exe") || !files.Contains("front-end.zip")) throw new InvalidDataException("安装包缺少工作台程序或界面资源。");
            if(AssemblyName.GetAssemblyName(Path.Combine(stage,"LabCompute.exe")).Version!=packageVersion)
                throw new InvalidDataException("安装器与工作台版本不一致。");
            if(!Directory.Exists(release)) {Directory.Move(stage,release);return;}
            var installed=new DirectoryInfo(release);
            if((installed.Attributes & FileAttributes.ReparsePoint)!=0 || installed.GetFileSystemInfos().Length!=files.Count)
                throw new IOException("目录里已存在不同的版本文件，请另选安装位置。");
            using(var sha=SHA256.Create()) {
                foreach(string name in files) {
                    string file=Path.Combine(release,name);
                    if((File.GetAttributes(file)&(FileAttributes.Directory|FileAttributes.ReparsePoint))!=0)
                        throw new IOException("安装目录中的文件类型无效。");
                    using(var a=File.OpenRead(Path.Combine(stage,name)))
                    using(var b=File.OpenRead(file))
                        if(BitConverter.ToString(sha.ComputeHash(a))!=BitConverter.ToString(sha.ComputeHash(b)))
                            throw new IOException("安装目录中的同版本文件已有修改，请另选安装位置。");
                }
            }
        } finally {
            if(Directory.Exists(stage)) {
                foreach(string name in files) File.Delete(Path.Combine(stage,name));
                Directory.Delete(stage);
            }
        }
    }

    // Prepare both shortcuts and the install location before replacing any existing registration.
    sealed class PendingFile {
        readonly string target, backup;
        public readonly string Temporary;
        bool replaced,committed;
        public PendingFile(string target) {
            this.target=target;
            string prefix=Path.Combine(Path.GetDirectoryName(target),".labcompute-"+Guid.NewGuid().ToString("N"));
            Temporary=prefix+Path.GetExtension(target); backup=prefix+".backup";
        }
        public void Commit() {
            replaced=File.Exists(target);
            if(replaced) File.Replace(Temporary,target,backup);
            else File.Move(Temporary,target);
            committed=true;
        }
        public void Undo() {
            if(!committed)return;
            if(replaced)File.Replace(backup,target,null);
            else File.Delete(target);
            committed=false;
        }
        public void Clean() {
            File.Delete(Temporary);
            if(committed)File.Delete(backup);
        }
    }

    static object Link(string path) {
        var type=Type.GetTypeFromProgID("WScript.Shell",true);
        object shell=Activator.CreateInstance(type);
        return type.InvokeMember("CreateShortcut",BindingFlags.InvokeMethod,null,shell,new object[]{path});
    }
    static void CheckShortcut(string path,IEnumerable<string> known,Version packageVersion) {
        if(!File.Exists(path))return;
        object link=Link(path);
        string old=link.GetType().InvokeMember("TargetPath",BindingFlags.GetProperty,null,link,null) as string;
        if(!InstallLocations.ContainsExecutable(known,old))throw new IOException("同名快捷方式指向其他应用："+path);
        if(File.Exists(old) && AssemblyName.GetAssemblyName(old).Version>packageVersion)
            throw new InvalidDataException("已安装的工作台版本更高，无法降级。");
    }
    static void WriteShortcut(string path,string exe) {
        object link=Link(path);
        var type=link.GetType();
        type.InvokeMember("TargetPath",BindingFlags.SetProperty,null,link,new object[]{exe});
        type.InvokeMember("WorkingDirectory",BindingFlags.SetProperty,null,link,new object[]{Path.GetDirectoryName(exe)});
        type.InvokeMember("Description",BindingFlags.SetProperty,null,link,new object[]{"LabCompute 实验室工作台"});
        type.InvokeMember("Save",BindingFlags.InvokeMethod,null,link,null);
    }
}
