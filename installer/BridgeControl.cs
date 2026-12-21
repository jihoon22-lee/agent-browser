using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Management;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace AgentBrowser.Installer {
    internal static class BridgeControl {
        static void ValidateLaunch(InstallState state) {
            NativeIO.PlainPath(state.DataDir);
            if(String.IsNullOrWhiteSpace(state.CurrentExe))throw new IOException("The current Bridge executable is missing.");
            string exe=InstallerEngine.Full(state.CurrentExe);var owners=state.OwnedFiles.Where(f=>InstallerEngine.Same(NativeIO.SafePath(state.InstallDir,f.Path),exe)).ToArray();
            if(owners.Length!=1||!File.Exists(exe)||!InstallerEngine.Same(NativeIO.FileHash(exe),owners[0].Sha256))throw new IOException("The current Bridge executable is not an exact owned file.");
        }
        /// Like Invoke, but returns stdout as well when the Bridge exits with an error.
        public static CommandResult Run(InstallState state,string[] args,int timeout) {ValidateLaunch(state);return NativeIO.Run(state.CurrentExe,args,state.InstallDir,new Dictionary<string,string>{{"AGENT_BROWSER_HOME",state.DataDir},{"AGENT_BROWSER_PORT",state.Port.ToString()}},timeout);}
        public static string Invoke(InstallState state,string[] args,int timeout=20000) {ValidateLaunch(state);return NativeIO.RunChecked(state.CurrentExe,args,state.InstallDir,new Dictionary<string,string>{{"AGENT_BROWSER_HOME",state.DataDir},{"AGENT_BROWSER_PORT",state.Port.ToString()}},timeout);}
        static Dictionary<string,object> Marker(InstallState state) {string path=Path.Combine(state.DataDir,".installer-bridge-process.json");return File.Exists(path)?InstallerEngine.Read<Dictionary<string,object>>(path):null;}
        static ManagementObject Verify(InstallState state,Dictionary<string,object> marker) {
            if(marker==null) return null;
            if((string)marker["Product"]!=InstallerEngine.Product||(string)marker["InstallId"]!=state.InstallId) throw new IOException("Bridge process ownership marker mismatch.");
            int pid=Convert.ToInt32(marker["Pid"]);if(pid<=0) throw new IOException("Invalid owned PID.");
            string expected=InstallerEngine.Full((string)marker["Executable"]);
            var owned=state.OwnedFiles.Where(f=>InstallerEngine.Same(NativeIO.SafePath(state.InstallDir,f.Path),expected)).ToArray();
            if(owned.Length!=1) throw new IOException("Recorded Bridge executable is not owned.");
            using(var query=new ManagementObjectSearcher("SELECT ExecutablePath, CommandLine, CreationDate FROM Win32_Process WHERE ProcessId="+pid))
            using(var results=query.Get()) {
                foreach(ManagementObject process in results) {
                    // Windows reuses PIDs. A live process with another identity (including a
                    // protected process whose path cannot be read) is not this Bridge: report
                    // "not running" so callers clean up the stale marker. Nothing is stopped.
                    string actualPath=process["ExecutablePath"] as string,commandLine=process["CommandLine"] as string,creation=process["CreationDate"] as string;
                    var expectedCreated=DateTime.Parse((string)marker["CreatedAt"],null,System.Globalization.DateTimeStyles.RoundtripKind).ToUniversalTime();
                    if(InstallerEngine.ProcessImage(actualPath)==null||String.IsNullOrEmpty(commandLine)||String.IsNullOrEmpty(creation)||!InstallerEngine.Same(InstallerEngine.ProcessImage(actualPath),expected)||!Regex.IsMatch(commandLine,@"(?:^|\s)serve\s+--port\s+"+Convert.ToInt32(marker["Port"])+@"(?:\s|$)")||ManagementDateTimeConverter.ToDateTime(creation).ToUniversalTime()!=expectedCreated) {process.Dispose();return null;}
                    if(!File.Exists(expected)||!InstallerEngine.Same(NativeIO.FileHash(expected),owned[0].Sha256)){process.Dispose();throw new IOException("Recorded Bridge executable is missing or changed; the live process was retained.");}
                    return process;
                }
            }return null;
        }
        /// How often Start ran; tests observe that a failing start is not repeated on a timer.
        internal static int Starts;
        /// A managed runtime start waits 60 s for readiness, plus WSL probes and cleanup. Every caller of
        /// `runtime start` allows this long, so a slow but successful start is not cut off.
        internal const int RuntimeStartMs=150000;
        /// A serve that an MCP proxy or `start` launched has no marker, so Stop and Start used to treat this
        /// installation's own Bridge as a stranger. It is adopted only when serve.pid names a process whose image
        /// is an exact owned Bridge executable of this installation, whose command line is `serve --port <port>`,
        /// and which accepts this data folder's token. Anything else is left alone and null is returned.
        internal static Dictionary<string,object> AdoptRunning(InstallState state) {
            try {
                string pidPath=Path.Combine(state.DataDir,"serve.pid");int pid;
                if(!File.Exists(pidPath)||!Int32.TryParse(File.ReadAllText(pidPath).Trim(),out pid)||pid<=0)return null;
                using(var query=new ManagementObjectSearcher("SELECT ExecutablePath, CommandLine, CreationDate FROM Win32_Process WHERE ProcessId="+pid))
                using(var results=query.Get()) {
                    foreach(ManagementObject process in results) using(process) {
                        string path=process["ExecutablePath"] as string,commandLine=process["CommandLine"] as string,creation=process["CreationDate"] as string;
                        string image=InstallerEngine.ProcessImage(path);
                        if(image==null||String.IsNullOrEmpty(commandLine)||String.IsNullOrEmpty(creation))return null;
                        var owned=state.OwnedFiles.Where(f=>String.Equals(Path.GetFileName(f.Path),"browser-bridge.exe",StringComparison.OrdinalIgnoreCase)&&InstallerEngine.Same(NativeIO.SafePath(state.InstallDir,f.Path),image)).ToArray();
                        if(owned.Length!=1||!InstallerEngine.Same(NativeIO.FileHash(image),owned[0].Sha256))return null;
                        if(!Regex.IsMatch(commandLine,@"(?:^|\s)serve\s+--port\s+"+state.Port+@"(?:\s|$)"))return null;
                        // Only a serve of this data folder accepts its token.
                        if(Run(state,new[]{"status","--json"},20000).ExitCode!=0)return null;
                        var marker=new Dictionary<string,object>{{"Product",InstallerEngine.Product},{"InstallId",state.InstallId},{"Pid",pid},{"Executable",image},{"Port",state.Port},{"CreatedAt",ManagementDateTimeConverter.ToDateTime(creation).ToUniversalTime().ToString("o")}};
                        NativeIO.WriteText(Path.Combine(state.DataDir,".installer-bridge-process.json"),NativeIO.Json.Serialize(marker));
                        return marker;
                    }
                }
            } catch(Exception) {/* Unverifiable: not adopted. */}
            return null;
        }
        static void RemoveStoppedMarker(InstallState state,Dictionary<string,object> marker) {
            if(marker==null)return;
            string path=Path.Combine(state.DataDir,".installer-bridge-process.json");NativeIO.PlainPath(path);var current=Marker(state);
            if(current==null)return;
            if(NativeIO.Json.Serialize(current)!=NativeIO.Json.Serialize(marker))throw new IOException("Bridge ownership marker changed during stop; it was preserved.");
            File.Delete(path);
        }
        /// Directories under app\ whose executables may still be in use: recorded by runtime.json or the
        /// Bridge marker, or running right now. Null when that cannot be determined; callers keep everything.
        public static HashSet<string> ReferencedAppDirectories(InstallState state) {
            var used=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            try {
                string appRoot=InstallerEngine.Full(Path.Combine(state.InstallDir,"app"))+"\\",runtime=Path.Combine(state.DataDir,"runtime.json");
                if(File.Exists(runtime)) {
                    var snapshot=InstallerEngine.Read<Dictionary<string,object>>(runtime);object records=null,profiles=null;
                    if(snapshot==null||!snapshot.TryGetValue("runtimes",out records)||!(records is Dictionary<string,object>)) return null;
                    snapshot.TryGetValue("profiles",out profiles);var known=profiles as Dictionary<string,object>;
                    foreach(var entry in (Dictionary<string,object>)records) {
                        var record=entry.Value as Dictionary<string,object>;object recorded=null;
                        if(record!=null&&record.TryGetValue("bridgeExecutable",out recorded)&&recorded is string&&((string)recorded).Length>0) {used.Add(Path.GetDirectoryName(InstallerEngine.Full((string)recorded)));continue;}
                        object profile=null,kind=null;if(known!=null) known.TryGetValue(entry.Key,out profile);
                        var typed=profile as Dictionary<string,object>;if(typed!=null) typed.TryGetValue("kind",out kind);
                        if((kind as string)!="external") return null;
                    }
                }
                var marker=Marker(state);object markerExe=null;
                if(marker!=null&&marker.TryGetValue("Executable",out markerExe)&&markerExe is string&&((string)markerExe).Length>0) used.Add(Path.GetDirectoryName(InstallerEngine.Full((string)markerExe)));
                using(var query=new ManagementObjectSearcher("SELECT ExecutablePath FROM Win32_Process"))
                using(var results=query.Get()) {
                    foreach(ManagementObject process in results) using(process) {
                        string reported=process["ExecutablePath"] as string;if(String.IsNullOrEmpty(reported)) continue;
                        // An image that cannot be read as a path could be one of ours: keep every executable.
                        string path=InstallerEngine.ProcessImage(reported);if(path==null) return null;
                        if(path.StartsWith(appRoot,StringComparison.OrdinalIgnoreCase)) used.Add(Path.GetDirectoryName(path));
                    }
                }
            } catch(Exception) {return null;}
            return used;
        }
        public static bool Stop(InstallState state) {
            var marker=Marker(state);using(var process=Verify(state,marker)) {if(process==null) {var adopted=AdoptRunning(state);if(adopted==null){RemoveStoppedMarker(state,marker);return false;}marker=adopted;}}
            using(var again=Verify(state,marker)) {
                if(again==null) {RemoveStoppedMarker(state,marker);return false;}
                try { using(var p=Process.GetProcessById(Convert.ToInt32(marker["Pid"]))) { try { p.Kill(); } catch(InvalidOperationException) {} if(!p.WaitForExit(5000)) throw new IOException("Owned Bridge did not stop."); } }
                catch(ArgumentException) { /* Process exited after verification. */ }
            }
            RemoveStoppedMarker(state,marker);return true;
        }
        public static void Start(InstallState state) {
            ValidateLaunch(state);
            InstallerEngine.Owned(state);Interlocked.Increment(ref Starts);
            var existing=Marker(state);bool replace=false;
            using(var verified=Verify(state,existing)) {
                if(verified!=null) {
                    if(InstallerEngine.Same((string)existing["Executable"],state.CurrentExe)&&Convert.ToInt32(existing["Port"])==state.Port)return;
                    // This installation's Bridge from another version or port: starting beside it only finds it
                    // answering, so it is replaced. (Left running, every later Start failed the same way.)
                    replace=true;
                } else {
                    // A serve nobody marked (restarted by an MCP proxy): take it over, or replace an older version's.
                    var adopted=AdoptRunning(state);
                    if(adopted!=null) {if(InstallerEngine.Same((string)adopted["Executable"],state.CurrentExe))return;replace=true;}
                }
            }
            if(replace)Stop(state);
            using(var startup=new BridgeStartJob(state.CurrentExe,state.InstallDir,new Dictionary<string,string>{{"AGENT_BROWSER_HOME",state.DataDir},{"AGENT_BROWSER_PORT",state.Port.ToString()}},state.Port)) {
            startup.Wait();
            int pid;string pidPath=Path.Combine(state.DataDir,"serve.pid");
            if(!File.Exists(pidPath)||!Int32.TryParse(File.ReadAllText(pidPath).Trim(),out pid)||pid<=0)throw new IOException("Bridge PID publication failed.");
            try {startup.RequireChild(pid);}
            catch(IOException) {
                // `start` found a serve that was already answering (it won the race with this launch).
                var adopted=AdoptRunning(state);
                if(adopted!=null&&InstallerEngine.Same((string)adopted["Executable"],state.CurrentExe))return;
                // An older version's serve won the race: stop it so the next start is not blocked by it.
                if(adopted!=null)Stop(state);
                throw;
            }
            using(var query=new ManagementObjectSearcher("SELECT ExecutablePath, CommandLine, CreationDate FROM Win32_Process WHERE ProcessId="+pid))
            using(var results=query.Get()) {
                foreach(ManagementObject process in results) using(process) {
                    string startedPath=process["ExecutablePath"] as string,startedCommand=process["CommandLine"] as string;
                    if(InstallerEngine.ProcessImage(startedPath)==null||String.IsNullOrEmpty(startedCommand)||!InstallerEngine.Same(InstallerEngine.ProcessImage(startedPath),state.CurrentExe)||!Regex.IsMatch(startedCommand,@"(?:^|\s)serve\s+--port\s+"+state.Port+@"(?:\s|$)")) throw new IOException("Bridge process identity could not be verified.");
                    var marker=new Dictionary<string,object>{{"Product",InstallerEngine.Product},{"InstallId",state.InstallId},{"Pid",pid},{"Executable",state.CurrentExe},{"Port",state.Port},{"CreatedAt",ManagementDateTimeConverter.ToDateTime((string)process["CreationDate"]).ToUniversalTime().ToString("o")}};
                    NativeIO.WriteText(Path.Combine(state.DataDir,".installer-bridge-process.json"),NativeIO.Json.Serialize(marker));
                    startup.Commit();
                    return;
                }
            }throw new IOException("Bridge process disappeared during startup.");
            }
        }
        // The caller holds the installation lock. New prompts check that lock
        // after opening their shared handle, so none can race this check.
        public static void RequireIdleHarness(InstallState state) {
            string path=Path.Combine(state.DataDir,"agents","active.lock");
            if(!File.Exists(path))return;
            NativeIO.PlainPath(path);
            try { using(File.Open(path,FileMode.Open,FileAccess.Read,FileShare.None)) {} }
            catch(IOException) { throw new IOException("Pi·OMP 작업이 끝났는지 확인할 수 없습니다. 패널에서 진행 중인 작업을 마치고 다시 시도하세요."); }
        }
        public static void RequireIdleRuntimes(InstallState state) {
            NativeIO.PlainPath(state.DataDir);
            string path=Path.Combine(state.DataDir,"runtime.json");if(!File.Exists(path))return;
            try {
                var snapshot=InstallerEngine.Read<Dictionary<string,object>>(path);
                var records=(Dictionary<string,object>)snapshot["runtimes"];
                if(records.Count==0)return;
                var profiles=(Dictionary<string,object>)snapshot["profiles"];
                foreach(var entry in records) {
                    object profileObj;
                    if(!profiles.TryGetValue(entry.Key,out profileObj)||!(profileObj is Dictionary<string,object>))throw new IOException();
                    var profile=(Dictionary<string,object>)profileObj;
                    if(String.Equals(profile["kind"] as string,"external",StringComparison.OrdinalIgnoreCase))continue;
                    var record=(Dictionary<string,object>)entry.Value;Uri uri;
                    if(!Uri.TryCreate((string)record["baseUrl"],UriKind.Absolute,out uri)||uri.Scheme!="http"||!uri.IsLoopback||uri.AbsolutePath!="/"||!String.IsNullOrEmpty(uri.UserInfo)||!String.IsNullOrEmpty(uri.Query)||!String.IsNullOrEmpty(uri.Fragment))throw new IOException();
                    string username=(string)record["username"],password=(string)record["password"];
                    if(String.IsNullOrEmpty(username)||String.IsNullOrEmpty(password))throw new IOException();
                    object apiVerObj;
                    bool isV2=record.TryGetValue("apiVersion",out apiVerObj)&&String.Equals(apiVerObj as string,"v2",StringComparison.OrdinalIgnoreCase);
                    var request=(System.Net.HttpWebRequest)System.Net.WebRequest.Create(new Uri(uri,isV2?"/api/session/active":"/session/status"));
                    request.Proxy=null;request.AllowAutoRedirect=false;request.Timeout=5000;request.ReadWriteTimeout=5000;
                    request.Headers["Authorization"]="Basic "+Convert.ToBase64String(Encoding.UTF8.GetBytes(username+":"+password));
                    try {
                        using(var response=(System.Net.HttpWebResponse)request.GetResponse())
                        using(var reader=new StreamReader(response.GetResponseStream())) {
                            if(response.StatusCode!=System.Net.HttpStatusCode.OK)throw new IOException();
                            var root=NativeIO.Json.DeserializeObject(reader.ReadToEnd()) as Dictionary<string,object>;
                            if(root==null)throw new IOException();
                            Dictionary<string,object> statuses;
                            if(isV2) {
                                object dataObj;
                                if(!root.TryGetValue("data",out dataObj)||!(dataObj is Dictionary<string,object>))throw new IOException();
                                statuses=(Dictionary<string,object>)dataObj;
                            } else {
                                statuses=root;
                            }
                            foreach(var status in statuses.Values) {
                                var value=status as Dictionary<string,object>;object type;
                                if(value==null||!value.TryGetValue("type",out type)||!(type is string)||(string)type!="idle")throw new IOException();
                            }
                        }
                    } catch(System.Net.WebException ex) {
                        if(ex.Status==System.Net.WebExceptionStatus.ConnectFailure&&IsRecordedLauncherDead(record,profile))continue;
                        throw;
                    }
                }
            } catch(Exception) {
                // Do not include URLs, server payloads or credentials in UI errors.
                throw new IOException("OpenCode 작업이 진행 중이거나 유휴 상태를 확인할 수 없습니다. 작업을 마친 뒤 다시 시도하거나 관리 프로필을 중지하세요. 업데이트와 런타임 중지를 시작하지 않았습니다.");
            }
        }
        static bool IsRecordedLauncherDead(Dictionary<string,object> record,Dictionary<string,object> profile) {
            if(!String.Equals(profile["kind"] as string,"windows",StringComparison.OrdinalIgnoreCase))return false;
            object launcherObj;
            if(!record.TryGetValue("launcher",out launcherObj)||!(launcherObj is Dictionary<string,object>))return false;
            var launcher=(Dictionary<string,object>)launcherObj;
            object pidObj;
            if(!launcher.TryGetValue("pid",out pidObj)||pidObj==null)return false;
            int pid;
            try{pid=Convert.ToInt32(pidObj);}catch{return false;}
            if(pid<=0)return false;
            try {
                using(var proc=Process.GetProcessById(pid)) {
                    if(proc.HasExited)return true;
                    object createdObj;
                    if(launcher.TryGetValue("created",out createdObj)&&createdObj!=null) {
                        long expectedTicks=Convert.ToInt64(createdObj);
                        if(expectedTicks>0&&proc.StartTime.ToFileTimeUtc()!=expectedTicks)return true;
                    }
                    return false;
                }
            } catch(ArgumentException) { return true; }
            catch { return false; }
        }
        public static List<string> StopRuntimes(InstallState state,List<string> stopped=null) {
            NativeIO.PlainPath(state.DataDir);
            var ids=stopped??new List<string>();string path=Path.Combine(state.DataDir,"runtime.json");if(!File.Exists(path)) return ids;
            var snapshot=InstallerEngine.Read<Dictionary<string,object>>(path);object records;
            if(!snapshot.TryGetValue("runtimes",out records)||!(records is Dictionary<string,object>))throw new IOException("Managed runtime records could not be verified; installation was retained.");
            if(((Dictionary<string,object>)records).Count==0)return ids;
            ValidateLaunch(state);
            var result=NativeIO.Run(state.CurrentExe,new [] {"runtime","stop-all","--json"},state.InstallDir,new Dictionary<string,string>{{"AGENT_BROWSER_HOME",state.DataDir},{"AGENT_BROWSER_PORT",state.Port.ToString()}},120000);
            if(String.IsNullOrWhiteSpace(result.Output))throw new IOException("Managed runtime cleanup did not return a report; installation was retained.");
            var report=NativeIO.Json.Deserialize<Dictionary<string,object>>(result.Output);
            foreach(var id in (System.Collections.IEnumerable)report["stoppedProfiles"])ids.Add((string)id);
            var errors=(System.Collections.IEnumerable)report["errors"];foreach(var error in errors)throw new IOException("A managed runtime could not be stopped; installation was retained.");
            if(result.ExitCode!=0)throw new IOException("Managed runtime cleanup failed; installation was retained.");return ids;
        }
    }
}
