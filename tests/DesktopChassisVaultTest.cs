using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using LabCompute.Desktop;

// Pure binding tests only. No calls to Credential Manager or to a BMC.
static class DesktopChassisVaultTest {
    const string Owner="owner",SystemPath="/redfish/v1/Systems/node";
    const string Address="https://bmc.invalid"+SystemPath;
    static readonly string Config=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"workspace","chassis.json");
    static void Reject(string path,string owner,string address,string pin) {
        Reject(()=>ChassisVault.Key(path,owner,address,pin));
    }
    static void Reject(Action check) {
        try { check(); }
        catch(InvalidDataException) { return; }
        throw new Exception("Invalid credential input accepted");
    }
    static void CheckShutdown(string bmcKey) {
        const string Host="node-1.example";
        string key=ChassisVault.ShutdownKey(Config,Owner,Host);
        if(!Regex.IsMatch(key,@"\ALabCompute/SystemShutdown/[0-9A-F]{64}\z") ||
           key!=ChassisVault.ShutdownKey(Path.Combine(Path.GetDirectoryName(Config),".","chassis.json"),Owner,Host))
            throw new Exception("Unexpected system shutdown target");
        foreach(string other in new [] {
            bmcKey,
            ChassisVault.ShutdownKey(Config+"2",Owner,Host),
            ChassisVault.ShutdownKey(Config,"Owner",Host),
            ChassisVault.ShutdownKey(Config,Owner,Host.ToUpperInvariant()),
            ChassisVault.ShutdownKey(Config,Owner,Host+"2")
        })if(other==key)throw new Exception("Shutdown credential reused outside binding");
        if(ChassisVault.ShutdownKey(Config,"ab","c")==ChassisVault.ShutdownKey(Config,"a","bc"))
            throw new Exception("Ambiguous binding fields");
        foreach(string invalid in new [] {null,""," ","a\0b"}) {
            Reject(()=>ChassisVault.ShutdownKey(invalid,Owner,Host));
            Reject(()=>ChassisVault.ShutdownKey(Config,invalid,Host));
            Reject(()=>ChassisVault.ShutdownKey(Config,Owner,invalid));
        }
        foreach(string host in new [] {"node\n","example:443",Address,"bad host","a\ud800b"})
            Reject(()=>ChassisVault.ShutdownKey(Config,Owner,host));
        // Exercise only the guards shared by the native entry points. No valid
        // or malformed test input may reach CredRead, CredWrite or CredDelete.
        ChassisVault.CheckTarget(key,true);
        ChassisVault.CheckTarget(bmcKey,false);
        Reject(()=>ChassisVault.CheckTarget(key,false));
        Reject(()=>ChassisVault.CheckTarget(bmcKey,true));
        foreach(string invalid in new [] {null,"",key+"\n",key.Substring(0,key.Length-1),key+"A",
                                         key.ToLowerInvariant(),"LabCompute/SystemShutdown/"+new string('X',64)})
            Reject(()=>ChassisVault.CheckTarget(invalid,true));
        ChassisVault.CheckShutdownPassword(" x ");
        ChassisVault.CheckShutdownPassword(new string('x',512));
        foreach(string invalid in new [] {null,"","a\0b",new string('x',513)})
            Reject(()=>ChassisVault.CheckShutdownPassword(invalid));
    }
    static void Main() {
        string pin=new string('F',64);
        string key=ChassisVault.Key(Config,Owner,Address,pin);
        // Existing saved BMC credentials must remain reachable after the refactor.
        using(var hash=SHA256.Create()) {
            string scope=String.Join("\0",Path.GetFullPath(Config),Owner,new Uri(Address).AbsoluteUri,pin);
            if(key!="LabCompute/BMC/"+BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(scope))).Replace("-",""))
                throw new Exception("BMC target changed");
        }
        if(!Regex.IsMatch(key,@"\ALabCompute/BMC/[0-9A-F]{64}\z") ||
           key!=ChassisVault.Key(Path.Combine(Path.GetDirectoryName(Config),".","chassis.json"),
                                Owner,Address,"ff:\r\nff- "+new string('f',60)))
            throw new Exception("Unexpected target or inconsistent fingerprint normalization");
        foreach(string other in new [] {
            ChassisVault.Key(Config+"2",Owner,Address,pin),
            ChassisVault.Key(Config,"Owner",Address,pin),
            ChassisVault.Key(Config,Owner,Address+"2",pin),
            ChassisVault.Key(Config,Owner,Address.Replace("node","Node"),pin),
            ChassisVault.Key(Config,Owner,"https://other.invalid"+SystemPath,pin),
            ChassisVault.Key(Config,Owner,"https://bmc.invalid:8443"+SystemPath,pin),
            ChassisVault.Key(Config,Owner,Address,null),
            ChassisVault.Key(Config,Owner,Address,new string('A',64))
        })if(other==key)throw new Exception("Credential reused outside binding");
        foreach(string address in new [] {
            null,"",SystemPath,"http://bmc.invalid"+SystemPath,"https://bmc.invalid",
            "https://bmc.invalid/redfish/v1/Systems/","https://@bmc.invalid"+SystemPath,
            "https://user@bmc.invalid"+SystemPath,Address+"?q",Address+"#x",Address+"/more",
            Address+"/../node",Address+"%2Fmore",Address.Replace("node",".."),
            Address.Replace("node","."),Address+"\\other",Address+"\n"
        })Reject(Config,Owner,address,null);
        Reject(null,Owner,Address,pin);
        Reject(Config," ",Address,pin);
        Reject(Config,"a\0b",Address,pin);
        Reject(Config,Owner,Address,"");
        Reject(Config,Owner,Address,"bad");
        Console.WriteLine("PASS BMC credential scope, trust normalization and invalid binding rejection");
        CheckShutdown(key);
        Console.WriteLine("PASS shutdown scope, target isolation and password validation");
    }
}
