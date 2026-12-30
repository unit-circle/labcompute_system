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
        const string Prefix="LabCompute/BMC/";
        const uint Generic=1, LocalMachine=2;
        const int NotFound=1168, MaxBlobBytes=2560;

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
            try {
                string scope=String.Join("\0",Path.GetFullPath(path),owner,system.AbsoluteUri,trust);
                using(var hash=SHA256.Create())
                    return Prefix+BitConverter.ToString(hash.ComputeHash(new UTF8Encoding(false,true).GetBytes(scope))).Replace("-","");
            } catch(ArgumentException) {} catch(NotSupportedException) {} catch(IOException) {} catch(SecurityException) {}
            throw new InvalidDataException("无法识别此工作区的机箱配置。");
        }
        static void CheckTarget(string key) {
            if(key==null || !Regex.IsMatch(key,@"\A"+Prefix+@"[0-9A-F]{64}\z"))
                throw new InvalidDataException("机箱凭据标识无效。");
        }
        static void CheckUser(string username) {
            if(String.IsNullOrWhiteSpace(username) || username.Length>513 || username.Contains(":") || username.IndexOf('\0')>=0)
                throw new InvalidDataException("请核对 BMC 账号。");
        }
        static InvalidDataException Failure(string operation,int error) {
            return new InvalidDataException("无法"+operation+" Windows 凭据管理器中的 BMC 凭据（错误 "+error+"）。");
        }
        internal static void Save(string key,string username,string password) {
            CheckTarget(key);
            CheckUser(username);
            if(String.IsNullOrEmpty(password) || password.Length>MaxBlobBytes/2 || password.IndexOf('\0')>=0)
                throw new InvalidDataException("请核对 BMC 密码是否为空、过长或包含无效字符。");
            var item=new Credential { Type=Generic,Persist=LocalMachine,CredentialBlobSize=(uint)(password.Length*2) };
            try {
                item.TargetName=Marshal.StringToCoTaskMemUni(key);
                item.UserName=Marshal.StringToCoTaskMemUni(username);
                item.CredentialBlob=Marshal.StringToCoTaskMemUni(password);
                if(!CredWriteW(ref item,0))throw Failure("保存",Marshal.GetLastWin32Error());
            } finally {
                if(item.CredentialBlob!=IntPtr.Zero)Marshal.ZeroFreeCoTaskMemUnicode(item.CredentialBlob);
                if(item.UserName!=IntPtr.Zero)Marshal.ZeroFreeCoTaskMemUnicode(item.UserName);
                Marshal.FreeCoTaskMem(item.TargetName);
            }
        }
        internal static NetworkCredential Read(string key) {
            CheckTarget(key);
            IntPtr data;
            if(!CredReadW(key,Generic,0,out data)) {
                int error=Marshal.GetLastWin32Error();
                if(error==NotFound)return null;
                throw Failure("读取",error);
            }
            var item=new Credential();
            try {
                item=(Credential)Marshal.PtrToStructure(data,typeof(Credential));
                if(item.Type!=Generic || item.Persist!=LocalMachine || Marshal.PtrToStringUni(item.TargetName)!=key ||
                   item.CredentialBlob==IntPtr.Zero || item.CredentialBlobSize==0 ||
                   item.CredentialBlobSize>MaxBlobBytes || item.CredentialBlobSize%2!=0)
                    throw new InvalidDataException("保存的 BMC 凭据无效，请重新输入。");
                string username=Marshal.PtrToStringUni(item.UserName);
                CheckUser(username);
                using(var secret=new SecureString()) {
                    for(int i=0;i<item.CredentialBlobSize;i+=2) {
                        char c=unchecked((char)Marshal.ReadInt16(item.CredentialBlob,i));
                        if(c=='\0')throw new InvalidDataException("保存的 BMC 密码无效，请重新输入。");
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
            CheckTarget(key);
            if(CredDeleteW(key,Generic,0))return;
            int error=Marshal.GetLastWin32Error();
            if(error!=NotFound)throw Failure("删除",error);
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
