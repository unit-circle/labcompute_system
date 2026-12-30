using System.Reflection;

[assembly: AssemblyVersion(LabCompute.Desktop.AppVersion.Number + ".0")]
[assembly: AssemblyFileVersion(LabCompute.Desktop.AppVersion.Number + ".0")]
[assembly: AssemblyInformationalVersion(LabCompute.Desktop.AppVersion.Number)]
[assembly: AssemblyProduct("LabCompute")]

namespace LabCompute.Desktop {
    static class AppVersion {
        // Must match the stable GitHub release tag (without its leading v).
        public const string Number = "0.1.17";
    }
}
