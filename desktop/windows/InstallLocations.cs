using System;
using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;

namespace LabCompute.Desktop {
    static class InstallLocations {
        internal const string WorkspaceMutexPrefix=@"Local\LabCompute.ManagedWorkspace.";
        internal static string UserData {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"LabCompute","Desktop"); }
        }
        internal static string RegistryFile(string data) { return Path.Combine(data,"install-roots.txt"); }
        internal static string Normalize(string path) {
            if(String.IsNullOrWhiteSpace(path) || !Regex.IsMatch(path.Trim(),@"\A[A-Za-z]:[\\/]"))
                throw new ArgumentException("请选择本机磁盘上的绝对路径，例如 D:\\Apps\\LabCompute。");
            string result=Path.GetFullPath(path.Trim());
            if(String.Equals(result,Path.GetPathRoot(result),StringComparison.OrdinalIgnoreCase))
                return Path.Combine(result,"LabCompute");
            return result.TrimEnd(Path.DirectorySeparatorChar,Path.AltDirectorySeparatorChar);
        }
        internal static List<string> Read(string data) {
            var roots=new List<string>();
            string file=RegistryFile(data);
            if(File.Exists(file)) {
                foreach(string line in File.ReadAllLines(file)) {
                    if(!String.IsNullOrWhiteSpace(line)) Add(roots,Normalize(line));
                }
            }
            Add(roots,Path.Combine(data,"app"));
            return roots;
        }
        internal static void Add(List<string> roots,string root) {
            if(!roots.Exists(path=>String.Equals(path,root,StringComparison.OrdinalIgnoreCase))) roots.Add(root);
        }
        internal static bool ContainsExecutable(IEnumerable<string> roots,string path) {
            if(String.IsNullOrWhiteSpace(path) || !Path.IsPathRooted(path) ||
                !String.Equals(Path.GetFileName(path),"LabCompute.exe",StringComparison.OrdinalIgnoreCase)) return false;
            var version=new FileInfo(path).Directory;
            if(version==null || version.Parent==null || !Regex.IsMatch(version.Name,@"\A[0-9a-fA-F]{16}\z")) return false;
            foreach(string root in roots)
                if(String.Equals(version.Parent.FullName,root,StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }
    }
}
