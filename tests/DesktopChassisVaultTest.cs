using System;
using System.IO;
using System.Text.RegularExpressions;
using LabCompute.Desktop;

// Pure binding tests only. No calls to Credential Manager or to a BMC.
static class DesktopChassisVaultTest {
    const string Owner="owner",SystemPath="/redfish/v1/Systems/node";
    const string Address="https://bmc.invalid"+SystemPath;
    static readonly string Config=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"workspace","chassis.json");
    static void Reject(string path,string owner,string address,string pin) {
        try { ChassisVault.Key(path,owner,address,pin); }
        catch(InvalidDataException) { return; }
        throw new Exception("Invalid binding accepted");
    }
    static void Main() {
        string pin=new string('F',64);
        string key=ChassisVault.Key(Config,Owner,Address,pin);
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
    }
}
