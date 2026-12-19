using System;
using System.Linq;

namespace AgentBrowser.Installer {
    // The engine fixtures copy this image under a new name and run it as a
    // synthetic Bridge. Keep the installer and fixtures in one assembly.
    internal static class InstallerTestRunner {
        [STAThread]
        public static int Main(string[] args) {
            if (args.Length == 0 || args[0] != "--suite")
                return NativeEngineTests.Main(args);

            var rest = args.Skip(2).ToArray();
            switch (args.ElementAtOrDefault(1)) {
                case "SetupFlowTests": return SetupFlowTests.Main(rest);
                case "ManagedPathTests": return ManagedPathTests.Main(rest);
                case "SetupDisplayTests": return SetupDisplayTests.Main(rest);
                case "NativeCoreTests": return NativeCoreTests.Main(rest);
                default: throw new ArgumentException("Unknown installer regression suite");
            }
        }
    }
}
