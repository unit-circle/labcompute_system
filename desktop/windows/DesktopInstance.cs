using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Collections.Generic;
using System.Threading;
using System.Windows.Forms;

namespace LabCompute.Desktop {
    static class DesktopInstance {
        [DllImport("advapi32.dll",SetLastError=true)]
        static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
        [DllImport("kernel32.dll")]
        static extern bool CloseHandle(IntPtr handle);
        [DllImport("user32.dll")]
        static extern bool IsIconic(IntPtr window);
        [DllImport("user32.dll")]
        static extern bool ShowWindowAsync(IntPtr window,int command);
        [DllImport("user32.dll")]
        static extern bool SetForegroundWindow(IntPtr window);
        [DllImport("user32.dll")]
        static extern IntPtr GetLastActivePopup(IntPtr window);

        static bool SameUser(Process process,SecurityIdentifier expected) {
            IntPtr token;
            if(!OpenProcessToken(process.Handle,8,out token)) return false;
            try {
                using(var identity=new WindowsIdentity(token)) return expected.Equals(identity.User);
            } finally { CloseHandle(token); }
        }
        static IntPtr FindWindow(List<string> roots,SecurityIdentifier user,int sessionId,int ownId) {
            IntPtr result=IntPtr.Zero;
            foreach(var candidate in Process.GetProcessesByName("LabCompute")) {
                using(candidate) {
                    if(result!=IntPtr.Zero) continue;
                    try {
                        if(candidate.Id!=ownId && candidate.SessionId==sessionId &&
                            candidate.MainWindowHandle!=IntPtr.Zero && InstallLocations.ContainsExecutable(roots,candidate.MainModule.FileName) &&
                            SameUser(candidate,user)) result=candidate.MainWindowHandle;
                    } catch(Win32Exception) { } catch(InvalidOperationException) { }
                }
            }
            return result;
        }
        public static void Run() {
            var roots=InstallLocations.Read(InstallLocations.UserData);
            if(!InstallLocations.ContainsExecutable(roots,Application.ExecutablePath)) {
                Application.Run(new Workspace());
                return;
            }
            using(var identity=WindowsIdentity.GetCurrent())
            using(var current=Process.GetCurrentProcess())
            using(var gate=new Mutex(false,@"Local\LabCompute.ManagedWorkspace."+identity.User.Value)) {
                bool first;
                try { first=gate.WaitOne(0); } catch(AbandonedMutexException) { first=true; }
                try {
                    var timeout=Stopwatch.StartNew();
                    do {
                        IntPtr window=FindWindow(roots,identity.User,current.SessionId,current.Id);
                        if(window!=IntPtr.Zero) {
                            if(IsIconic(window)) ShowWindowAsync(window,9);
                            IntPtr popup=GetLastActivePopup(window);
                            SetForegroundWindow(popup==IntPtr.Zero ? window : popup);
                            return;
                        }
                        if(first) { Application.Run(new Workspace()); return; }
                        Thread.Sleep(100);
                    } while(timeout.ElapsedMilliseconds<6000);
                } finally { if(first) gate.ReleaseMutex(); }
            }
        }
    }
}
