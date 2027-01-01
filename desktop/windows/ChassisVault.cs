using System;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Security;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace LabCompute.Desktop {
    internal static class ChassisVault {
        const string Prefix="LabCompute/BMC/", ShutdownPrefix="LabCompute/SystemShutdown/";
        const string ShutdownUser="SystemShutdown";
        const uint Generic=1, LocalMachine=2;
        const int NotFound=1168, MaxBlobBytes=2560, MaxShutdownChars=512;

        // Derive the target locally from the verified binding. Never store a target
        // name in chassis.json or accept one from the page.
        internal static string Key(string path,string owner,string address,string pin) {
            Uri system;
            if(String.IsNullOrWhiteSpace(path) || String.IsNullOrWhiteSpace(owner) || owner.IndexOf('\0')>=0 ||
               !Uri.TryCreate(address,UriKind.Absolute,out system) || !system.IsWellFormedOriginalString() ||
               !Regex.IsMatch(address,@"\A(?i:https)://[^\\/@?#%\s]+/redfish/v1/Systems/[A-Za-z0-9_.~-]+/?\z") ||
               !Regex.IsMatch(system.AbsolutePath,@"\A/redfish/v1/Systems/[A-Za-z0-9_.~-]+/?\z"))
                throw new InvalidDataException("请先核对工作区、群主和完整的 HTTPS Redfish 系统地址。");
            string trust=ChassisPower.NormalizeFingerprint(pin)??"Windows";
            return Target(Prefix,path,owner,system.AbsoluteUri,trust);
        }
        // Bind the confirmation password to the exact hostname checked by the
        // portal and the verified owner ID, independently of any BMC profile.
        internal static string ShutdownKey(string path,string owner,string hostname) {
            if(String.IsNullOrWhiteSpace(path) || path.IndexOf('\0')>=0 ||
               String.IsNullOrWhiteSpace(owner) || Regex.IsMatch(owner,@"[\s\p{Cc}]") ||
               String.IsNullOrWhiteSpace(hostname) || Regex.IsMatch(hostname,@"[\s\p{Cc}/\\:@?#]"))
                throw new InvalidDataException("请先核对工作区、群主和系统主机名。");
            return Target(ShutdownPrefix,path,owner,hostname);
        }
        static string Target(string prefix,string path,params string[] fields) {
            try {
                string scope=Path.GetFullPath(path)+"\0"+String.Join("\0",fields);
                using(var hash=SHA256.Create())
                    return prefix+BitConverter.ToString(hash.ComputeHash(new UTF8Encoding(false,true).GetBytes(scope))).Replace("-","");
            } catch(ArgumentException) {} catch(NotSupportedException) {} catch(IOException) {} catch(SecurityException) {}
            throw new InvalidDataException("无法识别此工作区的电源配置。");
        }
        internal static void CheckTarget(string key,bool shutdown) {
            string prefix=shutdown?ShutdownPrefix:Prefix;
            if(key==null || !Regex.IsMatch(key,@"\A"+prefix+@"[0-9A-F]{64}\z"))
                throw new InvalidDataException(shutdown?"系统关机凭据标识无效。":"机箱凭据标识无效。");
        }
        static void CheckUser(string username) {
            if(String.IsNullOrWhiteSpace(username) || username.Length>513 || username.Contains(":") || username.IndexOf('\0')>=0)
                throw new InvalidDataException("请核对 BMC 账号。");
        }
        static InvalidDataException Failure(string operation,int error,bool shutdown) {
            return new InvalidDataException("无法"+operation+" Windows 凭据管理器中的"+(shutdown?"系统关机":" BMC ")+"凭据（错误 "+error+"）。");
        }
        internal static void CheckShutdownPassword(string password) {
            if(String.IsNullOrEmpty(password) || password.Length>MaxShutdownChars || password.IndexOf('\0')>=0)
                throw new InvalidDataException("请核对系统关机确认密码是否为空、过长或包含无效字符。");
        }
        internal static void Save(string key,string username,string password) {
            CheckTarget(key,false);
            CheckUser(username);
            if(String.IsNullOrEmpty(password) || password.Length>MaxBlobBytes/2 || password.IndexOf('\0')>=0)
                throw new InvalidDataException("请核对 BMC 密码是否为空、过长或包含无效字符。");
            WriteCredential(key,username,password,false);
        }
        internal static void SaveShutdown(string key,string password) {
            CheckTarget(key,true);
            CheckShutdownPassword(password);
            WriteCredential(key,ShutdownUser,password,true);
        }
        static void WriteCredential(string key,string username,string password,bool shutdown) {
            var item=new Credential { Type=Generic,Persist=LocalMachine,CredentialBlobSize=(uint)(password.Length*2) };
            try {
                item.TargetName=Marshal.StringToCoTaskMemUni(key);
                item.UserName=Marshal.StringToCoTaskMemUni(username);
                item.CredentialBlob=Marshal.StringToCoTaskMemUni(password);
                if(!CredWriteW(ref item,0))throw Failure("保存",Marshal.GetLastWin32Error(),shutdown);
            } finally {
                if(item.CredentialBlob!=IntPtr.Zero)Marshal.ZeroFreeCoTaskMemUnicode(item.CredentialBlob);
                if(item.UserName!=IntPtr.Zero)Marshal.ZeroFreeCoTaskMemUnicode(item.UserName);
                Marshal.FreeCoTaskMem(item.TargetName);
            }
        }
        internal static NetworkCredential Read(string key) {
            return ReadCredential(key,false);
        }
        internal static string ReadShutdown(string key) {
            var stored=ReadCredential(key,true);
            return stored==null?null:stored.Password;
        }
        static NetworkCredential ReadCredential(string key,bool shutdown) {
            CheckTarget(key,shutdown);
            IntPtr data;
            if(!CredReadW(key,Generic,0,out data)) {
                int error=Marshal.GetLastWin32Error();
                if(error==NotFound)return null;
                throw Failure("读取",error,shutdown);
            }
            var item=new Credential();
            try {
                item=(Credential)Marshal.PtrToStructure(data,typeof(Credential));
                if(item.Type!=Generic || item.Persist!=LocalMachine || Marshal.PtrToStringUni(item.TargetName)!=key ||
                   item.CredentialBlob==IntPtr.Zero || item.CredentialBlobSize==0 ||
                   item.CredentialBlobSize>(shutdown?MaxShutdownChars*2:MaxBlobBytes) || item.CredentialBlobSize%2!=0)
                    throw new InvalidDataException(shutdown?"保存的系统关机凭据无效，请重新输入。":"保存的 BMC 凭据无效，请重新输入。");
                string username=Marshal.PtrToStringUni(item.UserName);
                if(shutdown) {
                    if(username!=ShutdownUser)throw new InvalidDataException("保存的系统关机凭据无效，请重新输入。");
                } else CheckUser(username);
                using(var secret=new SecureString()) {
                    for(int i=0;i<item.CredentialBlobSize;i+=2) {
                        char c=unchecked((char)Marshal.ReadInt16(item.CredentialBlob,i));
                        if(c=='\0')throw new InvalidDataException(shutdown?"保存的系统关机密码无效，请重新输入。":"保存的 BMC 密码无效，请重新输入。");
                        secret.AppendChar(c);
                    }
                    return new NetworkCredential(username,secret);
                }
            } finally {
                // CredRead returns one allocation. Clear the counted blob, then
                // release the entire allocation exactly once with CredFree.
                try {
                    if(item.CredentialBlob!=IntPtr.Zero && item.CredentialBlobSize<=MaxBlobBytes)
                        for(int i=0;i<item.CredentialBlobSize;i++)Marshal.WriteByte(item.CredentialBlob,i,0);
                } finally { CredFree(data); }
            }
        }
        internal static void Remove(string key) {
            DeleteCredential(key,false);
        }
        internal static void RemoveShutdown(string key) {
            DeleteCredential(key,true);
        }
        static void DeleteCredential(string key,bool shutdown) {
            CheckTarget(key,shutdown);
            if(CredDeleteW(key,Generic,0))return;
            int error=Marshal.GetLastWin32Error();
            if(error!=NotFound)throw Failure("删除",error,shutdown);
        }

        [StructLayout(LayoutKind.Sequential)]
        struct Credential {
            internal uint Flags,Type;
            internal IntPtr TargetName,Comment;
            internal System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
            internal uint CredentialBlobSize;
            internal IntPtr CredentialBlob;
            internal uint Persist,AttributeCount;
            internal IntPtr Attributes,TargetAlias,UserName;
        }
        [DllImport("advapi32.dll",ExactSpelling=true,SetLastError=true)]
        static extern bool CredWriteW(ref Credential item,uint flags);
        [DllImport("advapi32.dll",ExactSpelling=true,SetLastError=true,CharSet=CharSet.Unicode)]
        static extern bool CredReadW(string target,uint type,uint flags,out IntPtr data);
        [DllImport("advapi32.dll",ExactSpelling=true,SetLastError=true,CharSet=CharSet.Unicode)]
        static extern bool CredDeleteW(string target,uint type,uint flags);
        [DllImport("advapi32.dll",ExactSpelling=true)]
        static extern void CredFree(IntPtr data);
    }
}
