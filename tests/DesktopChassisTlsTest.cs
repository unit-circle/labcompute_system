using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Threading;
using LabCompute.Desktop;

// Match Desktop.cs so the test uses the same Windows TLS defaults.
[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")]

// Run through windows_chassis_tls.py, which changes certificates on one loopback port.
static class DesktopChassisTlsTest {
    static string Read(ChassisPower api) {
        try {
            var result=api.Read(CancellationToken.None).GetAwaiter().GetResult();
            if(result.Name!="Fixture" || result.State!="Off")throw new Exception("Wrong Redfish response");
            return "accepted";
        } catch(HttpRequestException) {
            return "rejected";
        } catch(InvalidDataException) {
            return "rejected";
        }
    }

    static void Main(string[] args) {
        string address="https://127.0.0.1:"+UInt16.Parse(args[0])+"/redfish/v1/Systems/node";
        string valid=new string('F',64);
        if(ChassisPower.NormalizeFingerprint(null)!=null ||
           ChassisPower.NormalizeFingerprint("ff:\r\nff- "+new string('f',60))!=valid)
            throw new Exception("Fingerprint format");
        foreach(string invalid in new[]{"", "  ", valid+"1", valid.Substring(1), valid.Substring(1)+"x"}) {
            try {
                ChassisPower.NormalizeFingerprint(invalid);
                throw new Exception("Accepted malformed fingerprint");
            } catch(InvalidDataException) {}
        }
        var original=ServicePointManager.ServerCertificateValidationCallback;
        ChassisPower api=null;
        try {
            string pin;
            while((pin=Console.ReadLine())!=null) {
                string result;
                if(pin.StartsWith("probe:") || pin.StartsWith("forbidden:")) {
                    var message=ChassisPower.CheckCertificate(address,pin.Substring(pin.IndexOf(':')+1),CancellationToken.None)
                                            .GetAwaiter().GetResult();
                    if(!message.Contains(pin.StartsWith("probe:")?"Redfish 1.8.0":"拒绝匿名访问"))
                        throw new Exception("Failed anonymous probe");
                    result="accepted";
                }else{
                    if(pin!="reuse") {
                        if(api!=null)api.Dispose();
                        api=new ChassisPower(address,"fixture","fake",null,pin=="" ? null : pin);
                    }
                    result=Read(api);
                }
                if(ServicePointManager.ServerCertificateValidationCallback!=original)
                    throw new Exception("Client changed process-wide certificate validation");
                Console.WriteLine(result);
            }
        } finally {
            if(api!=null)api.Dispose();
        }
    }
}
