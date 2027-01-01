using System;using System.IO;using System.Linq;using System.Threading;using System.Collections.Generic;using System.Reflection;using System.Management;using System.Diagnostics;using System.Security.AccessControl;using System.Security.Principal;using Microsoft.Win32;
namespace AgentBrowser.Installer {
internal static class InstallerReviewTests {
 static int failures,count;static string root,package;
 static void Assert(bool value,string message){if(!value)throw new Exception(message);}
 static void Case(string name,Action<SetupOptions> action){
  var options=new SetupOptions{PackageDir=package,InstallDir=Path.Combine(root,name),Startup=false,Start=false};
  try{InstallerEngine.PrivateDirectory(options.InstallDir);action(options);count++;Console.WriteLine("PASS REVIEW "+name);}catch(Exception error){failures++;Console.WriteLine("FAIL REVIEW "+name+": "+error.GetBaseException().Message);}
  finally{var state=InstallerEngine.State(options.InstallDir);if(state!=null)try{InstallerEngine.Apply(InstallerEngine.Prepare(new SetupOptions{Operation="uninstall",InstallDir=options.InstallDir}),CancellationToken.None,s=>{});}catch(Exception e){Console.WriteLine("REVIEW cleanup: "+e.Message);}}
 }
 static bool Alive(int pid){try{using(var p=Process.GetProcessById(pid))return !p.HasExited;}catch(ArgumentException){return false;}}
 static int FreePort(){var listener=new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback,0);listener.Start();int port=((System.Net.IPEndPoint)listener.LocalEndpoint).Port;listener.Stop();return port;}
 static int ServePid(InstallState s){string f=Path.Combine(s.DataDir,"serve.pid");int pid;return File.Exists(f)&&Int32.TryParse(File.ReadAllText(f).Trim(),out pid)?pid:0;}
 static string MarkerPath(InstallState s){return Path.Combine(s.DataDir,".installer-bridge-process.json");}
 // Leaves this installation's serve running without the installer's marker, as after a Bridge crash
 // followed by an MCP proxy (or `browser-bridge.exe start`) launching it again.
 static int Unmarked(InstallState s){
  int running=ServePid(s);
  if(running>0&&Alive(running))using(var p=Process.GetProcessById(running)){Assert(p.MainModule.FileName.StartsWith(s.InstallDir,StringComparison.OrdinalIgnoreCase),"serve.pid is not the fixture Bridge");p.Kill();p.WaitForExit(5000);}
  if(File.Exists(MarkerPath(s)))File.Delete(MarkerPath(s));
  var run=BridgeControl.Run(s,new[]{"start","--port",s.Port.ToString()},30000);Assert(run.ExitCode==0,"fixture start failed: "+run.Error);
  Thread.Sleep(300);int pid=ServePid(s);Assert(pid>0&&Alive(pid)&&!File.Exists(MarkerPath(s)),"no unmarked serve is running");return pid;
 }
 static void Apply(SetupOptions options){InstallerEngine.Apply(InstallerEngine.Prepare(options),CancellationToken.None,s=>{});}
 static string[] KeptCopies(string directory,string pattern){return Directory.Exists(directory)?Directory.GetFiles(directory,pattern).Where(InstallerEngine.IsKeptName).OrderBy(x=>x).ToArray():new string[0];}
 // After an update every recorded owned file matches its hash, and no kept copy is recorded.
 static void AllOwnedMatch(string root){var s=InstallerEngine.State(root);foreach(var f in s.OwnedFiles){string p=NativeIO.SafePath(root,f.Path);Assert(!File.Exists(p)||InstallerEngine.Same(NativeIO.FileHash(p),f.Sha256),"a recorded owned file does not match its hash: "+f.Path);Assert(!InstallerEngine.IsKeptName(f.Path),"a kept copy is recorded as owned: "+f.Path);}}
 // A copy of the fixture package under another version, optionally shipping one extra file.
 static string VersionedPackage(string name,string version,string extra){
  string target=Path.Combine(root,name);Directory.CreateDirectory(target);var manifest=InstallerEngine.Read<PackageManifest>(Path.Combine(package,"package-manifest.json"));
  foreach(var file in manifest.Files){string dest=NativeIO.SafePath(target,file.Path);Directory.CreateDirectory(Path.GetDirectoryName(dest));File.Copy(NativeIO.SafePath(package,file.Path),dest);}
  manifest.Version=version;string extensionPath=Path.Combine(target,"extension","manifest.json");var extension=InstallerEngine.Read<Dictionary<string,object>>(extensionPath);extension["version"]=version;NativeIO.WriteText(extensionPath,NativeIO.Json.Serialize(extension));manifest.Files.Single(f=>f.Path=="extension/manifest.json").Sha256=NativeIO.FileHash(extensionPath);
  if(extra!=null){string added=NativeIO.SafePath(target,extra);Directory.CreateDirectory(Path.GetDirectoryName(added));File.WriteAllText(added,"// synthetic asset "+version,NativeIO.Utf8);manifest.Files=manifest.Files.Concat(new[]{new OwnedFile{Path=extra,Sha256=NativeIO.FileHash(added)}}).ToArray();}
  NativeIO.WriteText(Path.Combine(target,"package-manifest.json"),NativeIO.Json.Serialize(manifest));return target;
 }
 public static int? SyntheticBridge(string[] args){string probe=Environment.GetEnvironmentVariable("AGENT_BROWSER_REVIEW_PROBE");if(args.Length==1&&args[0]=="--version"&&probe!=null){File.WriteAllText(probe,"ran");Console.WriteLine("opencode v2.6.7");return 0;}string data=Environment.GetEnvironmentVariable("AGENT_BROWSER_HOME");if(data==null)return null;var update=UpdateSynthetic(args,data);if(update.HasValue)return update.Value;if(args.Length>0&&args[0]=="start"&&File.Exists(Path.Combine(data,".review-unowned-fixture"))){File.WriteAllText(Path.Combine(data,"unowned-ran.txt"),"ran");return 0;}string slowReady=Path.Combine(data,".review-runtime-slow-ready");if(args.Length>1&&args[0]=="runtime"&&args[1]=="start"&&File.Exists(slowReady)){Thread.Sleep(Int32.Parse(File.ReadAllText(slowReady)));Console.WriteLine("{\"state\":\"ready\",\"version\":\"2.6.7\"}");return 0;}if(args.Length>1&&args[0]=="runtime"&&File.Exists(Path.Combine(data,".review-runtime-slow"))){if(args[1]=="stop-all"){Console.WriteLine("{\"stoppedProfiles\":[\"slow\"],\"errors\":[\"synthetic failure\"]}");return 1;}if(args[1]=="start"){Thread.Sleep(70000);File.AppendAllText(Path.Combine(data,"restart-attempts.txt"),args.Last()+"\n");return 0;}}if(args.Length>1&&args[0]=="runtime"&&File.Exists(Path.Combine(data,".review-runtime-fixture"))){if(args[1]=="stop-all"){Console.WriteLine("{\"stoppedProfiles\":[\"broken\",\"healthy\"],\"errors\":[\"synthetic failure\"]}");return 1;}if(args[1]=="start"){string id=args.Last();File.AppendAllText(Path.Combine(data,"restart-attempts.txt"),id+"\n");return id=="broken"?1:0;}}return null;}

 static int? UpdateSynthetic(string[] args,string data) {
  string marker=Path.Combine(data,".update-runtime-fixture");
  if(!File.Exists(marker)||args.Length<2||args[0]!="runtime")return null;
  string exe=Assembly.GetExecutingAssembly().Location;
  File.AppendAllText(Path.Combine(data,"update-runtime-events.txt"),args[1]+"|"+exe+"\n");
  if(args[1]=="stop-all"){Console.WriteLine("{\"stoppedProfiles\":[\"owned\"],\"skippedExternal\":[\"external\"],\"errors\":[]}");return 0;}
  if(args[1]=="start")return 0;
  return 1;
 }
 sealed class IdleServer:IDisposable {
  readonly System.Net.Sockets.TcpListener listener;readonly Thread thread;public readonly string Url;
  public IdleServer(string body) {
   listener=new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback,0);listener.Start();
   Url="http://127.0.0.1:"+((System.Net.IPEndPoint)listener.LocalEndpoint).Port;
   thread=new Thread(()=>{try{while(true)using(var socket=listener.AcceptTcpClient())using(var stream=socket.GetStream()){
    socket.ReceiveTimeout=3000;var reader=new StreamReader(stream);string request=reader.ReadLine(),line;bool auth=false;
    while(!String.IsNullOrEmpty(line=reader.ReadLine()))if(line=="Authorization: Basic dXNlcjpwYXNz")auth=true;
    string payload=auth&&request=="GET /session/status HTTP/1.1"?body:"unauthorized";
    byte[] bytes=NativeIO.Utf8.GetBytes(payload),header=System.Text.Encoding.ASCII.GetBytes("HTTP/1.1 "+(auth?"200 OK":"401 Unauthorized")+"\r\nContent-Type: application/json\r\nContent-Length: "+bytes.Length+"\r\nConnection: close\r\n\r\n");
    stream.Write(header,0,header.Length);stream.Write(bytes,0,bytes.Length);
   }}catch(System.Net.Sockets.SocketException){}});
   thread.IsBackground=true;thread.Start();
  }
  public void Dispose(){listener.Stop();thread.Join(5000);}
 }
 public static void UpdateRuntimeCases(string destination=null,string source=null) {
  if(destination!=null){root=destination;package=source;Directory.CreateDirectory(root);}
  foreach(string mode in new[]{"idle","busy","retry","unknown","cancel"})Case("update-managed-runtime-"+mode,o=>{
   Apply(o);var old=InstallerEngine.State(o.InstallDir);string statePath=Path.Combine(o.InstallDir,InstallerEngine.StateName);
   string fake=Path.Combine(o.InstallDir,"old-runtime-bridge.exe");File.Copy(Assembly.GetExecutingAssembly().Location,fake);
   old.CurrentExe=fake;old.OwnedFiles=old.OwnedFiles.Concat(new[]{new OwnedFile{Path="old-runtime-bridge.exe",Sha256=NativeIO.FileHash(fake)}}).ToArray();
   NativeIO.WriteText(statePath,NativeIO.Json.Serialize(old));
   string marker=Path.Combine(old.DataDir,".update-runtime-fixture"),runtime=Path.Combine(old.DataDir,"runtime.json"),events=Path.Combine(old.DataDir,"update-runtime-events.txt");
   File.WriteAllText(marker,"fixture");
   using(var server=new IdleServer((mode=="busy"||mode=="retry")?"{\"session\":{\"type\":\""+mode+"\"}}":mode=="unknown"?"[]":"{}")) {
    NativeIO.WriteText(runtime,NativeIO.Json.Serialize(new {profiles=new Dictionary<string,object>{{"owned",new{kind="windows"}},{"external",new{kind="external"}}},runtimes=new Dictionary<string,object>{{"owned",new{baseUrl=server.Url,username="user",password="pass"}},{"external",new{baseUrl="https://external.invalid"}}}}));
    o.Operation="update";var plan=InstallerEngine.Prepare(o);
    var binary=plan.Changes.SingleOrDefault(c=>InstallerEngine.Same(c.Path,plan.Next.CurrentExe));
    if(binary==null){binary=new Change{Path=plan.Next.CurrentExe,Expected=NativeIO.FileHash(plan.Next.CurrentExe)};plan.Changes.Add(binary);}
    binary.Bytes=File.ReadAllBytes(Assembly.GetExecutingAssembly().Location);
    plan.Next.OwnedFiles.Single(f=>InstallerEngine.Same(NativeIO.SafePath(o.InstallDir,f.Path),plan.Next.CurrentExe)).Sha256=NativeIO.Hash(binary.Bytes);
    var cancel=new CancellationTokenSource();bool failed=false;
    try{InstallerEngine.Apply(plan,cancel.Token,msg=>{if(mode=="cancel"&&msg.StartsWith("파일 적용"))cancel.Cancel();});}catch(Exception){failed=true;}
    string[] actions=File.Exists(events)?File.ReadAllLines(events):new string[0];
    if(mode=="busy"||mode=="retry"||mode=="unknown"){Assert(failed&&actions.Length==0,"busy or unverified runtime was changed");Assert(InstallerEngine.State(o.InstallDir).CurrentExe==fake,"blocked update changed install");}
    else if(mode=="cancel"){Assert(failed&&actions.SequenceEqual(new[]{"stop-all|"+fake,"start|"+fake}),"rollback did not restore old managed runtime");}
    else {Assert(!failed&&actions.SequenceEqual(new[]{"stop-all|"+fake}),"Start=false did not leave the old runtime stopped");Assert(InstallerEngine.State(o.InstallDir).CurrentExe==plan.Next.CurrentExe,"update not committed");}
   }
   File.Delete(runtime);File.Delete(marker);
  });
  Case("unchanged-update-retains-runtime",o=>{
   Apply(o);var state=InstallerEngine.State(o.InstallDir);string runtime=Path.Combine(state.DataDir,"runtime.json");
   File.WriteAllText(runtime,"{\"profiles\":{\"owned\":{\"kind\":\"windows\"}},\"runtimes\":{\"owned\":{\"baseUrl\":\"http://127.0.0.1:1\"}}}");
   try {string before=NativeIO.FileHash(runtime);o.Operation="update";Apply(o);Assert(NativeIO.FileHash(runtime)==before,"unchanged update changed the runtime record");}
   finally{File.Delete(runtime);}
  });
  if(failures>0)throw new Exception("Runtime update regressions failed");
 }
 public static int StartupOwnerFixture(string[] args){var state=InstallerEngine.State(args[1]);using(var job=new BridgeStartJob(state.CurrentExe,state.InstallDir,new Dictionary<string,string>{{"AGENT_BROWSER_HOME",state.DataDir},{"AGENT_BROWSER_PORT",state.Port.ToString()}},state.Port)){job.Wait();File.WriteAllText(args[2],"ready");Thread.Sleep(60000);}return 0;}
 public static void RunReleaseBoundaries(string destination,string source){root=destination;package=source;Directory.CreateDirectory(root);int previousFailures=failures;
  Case("final-replace-locked",o=>{string path=Path.Combine(o.InstallDir,"settings.json"),temp=path+".new",editor=path+".editor";File.WriteAllText(path,"original");File.WriteAllText(temp,"installer");File.WriteAllText(editor,"editor");using(var locked=new NativeIO.SettingsReplacement(path,NativeIO.FileHash(path))){bool writeBlocked=false,replaceBlocked=false;try{File.WriteAllText(path,"concurrent");}catch(IOException){writeBlocked=true;}try{File.Replace(editor,path,null);}catch(IOException){replaceBlocked=true;}Assert(writeBlocked&&replaceBlocked,"concurrent writer or replacer was not excluded");locked.Publish(temp);}Assert(File.ReadAllText(path)=="installer","verified replacement failed");Assert(Directory.GetFiles(o.InstallDir,"*.agent-browser-recovery-*").Length==0,"successful replacement leaked recovery file");});
  Case("final-replace-conflict",o=>{string path=Path.Combine(o.InstallDir,"settings.json");File.WriteAllText(path,"original");string expected=NativeIO.FileHash(path);File.WriteAllText(path,"editor");bool rejected=false;try{NativeIO.WriteText(path,"installer",expected);}catch(IOException){rejected=true;}Assert(rejected&&File.ReadAllText(path)=="editor","changed settings overwritten");using(var writer=new FileStream(path,FileMode.Open,FileAccess.ReadWrite,FileShare.ReadWrite|FileShare.Delete)){rejected=false;try{NativeIO.WriteText(path,"installer",NativeIO.FileHash(path));}catch(IOException){rejected=true;}Assert(rejected,"active writer was not rejected");}});
  Case("final-delete-changed",o=>{string path=Path.Combine(o.InstallDir,"settings.json");File.WriteAllText(path,"original");string expected=NativeIO.FileHash(path);File.WriteAllText(path,"concurrent user edit");bool rejected=false;try{NativeIO.DeleteExpected(path,expected);}catch(IOException){rejected=true;}Assert(rejected&&File.Exists(path)&&File.ReadAllText(path)=="concurrent user edit","deletion discarded changed bytes");NativeIO.DeleteExpected(path,NativeIO.FileHash(path));Assert(!File.Exists(path),"unchanged owned file was not deleted");});
  Case("final-delete-active-writer",o=>{string path=Path.Combine(o.InstallDir,"settings.json");File.WriteAllText(path,"original");string expected=NativeIO.FileHash(path);using(var writer=new FileStream(path,FileMode.Open,FileAccess.ReadWrite,FileShare.ReadWrite|FileShare.Delete)){bool rejected=false;try{NativeIO.DeleteExpected(path,expected);}catch(IOException){rejected=true;}Assert(rejected&&File.Exists(path),"deletion proceeded while a writer held the file");}});
  Case("final-rollback-keeps-restoring",o=>{string first=Path.Combine(o.InstallDir,"first.json"),last=Path.Combine(o.InstallDir,"last.json");File.WriteAllText(first,"first original");File.WriteAllText(last,"last original");var tx=new FileTransaction(o.InstallDir);tx.Write(new Change{Path=first,Expected=NativeIO.FileHash(first),Bytes=NativeIO.Utf8.GetBytes("installer first")});tx.Write(new Change{Path=last,Expected=NativeIO.FileHash(last),Bytes=NativeIO.Utf8.GetBytes("installer last")});File.WriteAllText(last,"concurrent user edit");bool conflict=false;try{tx.Rollback();}catch(IOException){conflict=true;}Assert(conflict&&File.ReadAllText(first)=="first original"&&File.ReadAllText(last)=="concurrent user edit","rollback conflict prevented unrelated restoration");Assert(File.Exists(Path.Combine(tx.Stage,"journal.json")),"recovery evidence missing");});
  foreach(bool afterPreview in new[]{false,true})Case("final-package-child-managed-"+afterPreview,o=>{string child=Path.Combine(o.InstallDir,"extension");Directory.CreateDirectory(child);var plan=afterPreview?InstallerEngine.Prepare(o):null;var acl=Directory.GetAccessControl(child);byte[] original=acl.GetSecurityDescriptorBinaryForm();acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier("S-1-1-0"),FileSystemRights.Modify,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));Directory.SetAccessControl(child,acl);try{string before=Directory.GetAccessControl(child).GetSecurityDescriptorSddlForm(AccessControlSections.Access);if(afterPreview)InstallerEngine.Apply(plan,CancellationToken.None,msg=>{});else InstallerEngine.Prepare(o);Assert(Directory.GetAccessControl(child).GetSecurityDescriptorSddlForm(AccessControlSections.Access)==before,"package destination ACL changed");}finally{var restore=new DirectorySecurity();restore.SetSecurityDescriptorBinaryForm(original,AccessControlSections.Access);Directory.SetAccessControl(child,restore);}});
  if(failures!=previousFailures)throw new Exception("Release boundary regressions failed");Console.WriteLine("PASS release boundary cases=7");
 }
 public static int Run(string destination,string source){root=destination;package=source;Directory.CreateDirectory(root);
  foreach(bool enable in new[]{true,false})Case("missing-startup-"+enable,o=>{o.Startup=true;o.StartupDir=Path.Combine(o.InstallDir,"startup");Apply(o);File.Delete(InstallerEngine.State(o.InstallDir).Startup.Path);o.Startup=enable;Apply(o);Assert(File.Exists(Path.Combine(o.StartupDir,"AgentBrowser.lnk"))==enable,"missing owned shortcut did not follow update choice");});
  Case("unicode-shortcut",o=>{string stage=Path.Combine(o.InstallDir,"עברית😀日本語");Directory.CreateDirectory(stage);var method=typeof(InstallerEngine).GetMethod("Shortcut",BindingFlags.NonPublic|BindingFlags.Static);var bytes=(byte[])method.Invoke(null,new object[]{stage,Path.Combine(stage,"target.exe"),stage});Assert(bytes.Length>0,"Unicode shortcut missing");});
  Case("created-settings-removal",o=>{string path=Path.Combine(o.InstallDir,"outside-config.json");o.Registrations.Add(new McpRecord{Kind="windows",Path=path});Apply(o);InstallerEngine.Apply(InstallerEngine.Prepare(new SetupOptions{Operation="uninstall",InstallDir=o.InstallDir}),CancellationToken.None,s=>{});Assert(!File.Exists(path),"installer-created empty settings file remains");});
  Case("created-settings-user-content",o=>{string path=Path.Combine(o.InstallDir,"outside-config.jsonc");o.Registrations.Add(new McpRecord{Kind="windows",Path=path});Apply(o);File.AppendAllText(path,"\n// keep my comment\n",NativeIO.Utf8);InstallerEngine.Apply(InstallerEngine.Prepare(new SetupOptions{Operation="uninstall",InstallDir=o.InstallDir}),CancellationToken.None,s=>{});Assert(File.ReadAllText(path).Contains("// keep my comment"),"uninstall removed a user comment");});
  Case("missing-startup-preview-race",o=>{o.Startup=true;o.StartupDir=Path.Combine(o.InstallDir,"startup");Apply(o);string path=InstallerEngine.State(o.InstallDir).Startup.Path;File.Delete(path);var plan=InstallerEngine.Prepare(o);File.WriteAllText(path,"concurrent user file",NativeIO.Utf8);bool rejected=false;try{InstallerEngine.Apply(plan,CancellationToken.None,s=>{});}catch(IOException){rejected=true;}Assert(rejected&&File.ReadAllText(path)=="concurrent user file","concurrent Startup file was overwritten");File.Delete(path);});
  Case("durable-settings-backup",o=>{string path=Path.Combine(o.InstallDir,"outside-config.jsonc");Directory.CreateDirectory(o.InstallDir);string original="{ // private fixture comment\n\"model\":\"test/original\"}";File.WriteAllText(path,original,NativeIO.Utf8);o.Registrations.Add(new McpRecord{Kind="windows",Path=path});Apply(o);var first=InstallerEngine.State(o.InstallDir).Mcps[0].Backups;Assert(first.Length>0&&File.ReadAllText(first[0])==original,"durable exact pre-edit backup missing");Apply(o);Assert(InstallerEngine.State(o.InstallDir).Mcps[0].Backups.Length==first.Length,"unchanged retry proliferated backups");InstallerEngine.Apply(InstallerEngine.Prepare(new SetupOptions{Operation="uninstall",InstallDir=o.InstallDir}),CancellationToken.None,s=>{});Assert(File.ReadAllText(first[0])==original,"uninstall deleted original backup");Assert(Directory.GetFiles(Path.GetDirectoryName(first[0]),"*.bak").Length==first.Length+1,"uninstall did not retain its pre-edit settings backup");});
  Case("committed-cleanup-warning",o=>{string block=null;var result=InstallerEngine.Apply(InstallerEngine.Prepare(o),CancellationToken.None,s=>{if(block==null&&s.StartsWith("파일 적용")){string stage=Directory.GetDirectories(o.InstallDir,".transaction-*").Single();block=Path.Combine(stage,"fixture-block");Directory.CreateDirectory(block);}});Assert(InstallerEngine.State(o.InstallDir)!=null&&result.Contains("설치 완료")&&result.Contains("경고"),"committed operation was not a success with warning");Directory.Delete(block);Directory.Delete(Path.GetDirectoryName(block));});
  foreach(string ext in new[]{"cmd","BaT"})Case(ext.ToLowerInvariant()+"-profile-contract",o=>{
   Apply(o);
   string launcher=Path.Combine(o.InstallDir,"OpenCode & fixture."+ext),marker=Path.Combine(o.InstallDir,"ran.txt");
   File.WriteAllText(launcher,"@echo off\r\necho ran>\"%~dp0ran.txt\"\r\necho 1.18.29\r\n",NativeIO.Utf8);
   bool rejected=false;
   try{ManagedProfile.Prepare(InstallerEngine.State(o.InstallDir),new OpenCodeCandidate{Kind="windows",Executable=launcher},"restricted","Restricted",o.InstallDir);}
   catch(IOException){rejected=true;}
   Assert(rejected&&!File.Exists(marker),"GUI must reject a launcher path the Bridge cannot save before probing");
  });
  Case("current-exe-must-be-owned",o=>{Apply(o);var state=InstallerEngine.State(o.InstallDir);File.WriteAllText(Path.Combine(state.DataDir,".review-unowned-fixture"),"fixture");state.CurrentExe=Assembly.GetExecutingAssembly().Location;try{BridgeControl.Start(state);}catch(IOException){}Assert(!File.Exists(Path.Combine(state.DataDir,"unowned-ran.txt")),"marker-controlled unowned executable ran");});
  // A registration whose entry the user deleted is not recreated by an automatic update: the update completes and
  // reports it as skipped. Selecting the file again registers it again.
  foreach(bool deleteFile in new[]{false,true})Case("explicit-mcp-reregister-"+deleteFile,o=>{string path=Path.Combine(o.InstallDir,"settings.jsonc");Directory.CreateDirectory(o.InstallDir);File.WriteAllText(path,"{\"model\":\"test/keep\"}",NativeIO.Utf8);o.Registrations.Add(new McpRecord{Kind="windows",Path=path});Apply(o);if(deleteFile)File.Delete(path);else File.WriteAllText(path,"{\"model\":\"test/keep\"}",NativeIO.Utf8);byte[] before=deleteFile?null:File.ReadAllBytes(path);var automatic=new SetupOptions{Operation="update",PackageDir=package,InstallDir=o.InstallDir,Start=false,Startup=false};var plan=InstallerEngine.Prepare(automatic);string result=InstallerEngine.Apply(plan,CancellationToken.None,s=>{});Assert(deleteFile?!File.Exists(path):File.ReadAllBytes(path).SequenceEqual(before),"missing registration was silently reclaimed without selection");Assert(plan.Skipped.Count==1&&InstallerEngine.Same(plan.Skipped[0].Item,path)&&plan.Skipped[0].Reason.Contains("삭제")&&result.Contains("settings.jsonc"),"the removed entry was not reported as skipped: "+result);Assert(InstallerEngine.State(o.InstallDir).Mcps.Any(m=>InstallerEngine.Same(m.Path,path)),"the skipped registration was dropped from the record");Apply(o);Assert(File.ReadAllText(path).Contains("\"browser\""),"explicit registration did not restore ownership");if(!deleteFile)Assert(File.ReadAllText(path).Contains("test/keep"),"reregister lost user model");});
  Case("modified-files-are-kept-on-update",o=>{
   Apply(o);string readme=Path.Combine(o.InstallDir,"README-install.md");byte[] shipped=File.ReadAllBytes(readme);
   File.WriteAllText(readme,"user edit 1",NativeIO.Utf8);
   o.Operation="update";var plan=InstallerEngine.Prepare(o);
   Assert(plan.Keep.Any(k=>InstallerEngine.Same(k.Path,readme))&&plan.Preview.Contains("보관"),"the modified file is not planned to be kept: "+plan.Preview);
   string result=InstallerEngine.Apply(plan,CancellationToken.None,s=>{});
   var first=KeptCopies(o.InstallDir,"README-install.user-modified-*.md");
   Assert(first.Length==1&&File.ReadAllText(first[0])=="user edit 1","the user's bytes were not kept");
   Assert(File.ReadAllBytes(readme).SequenceEqual(shipped),"the package file was not installed in its place");
   Assert(plan.Kept.Count==1&&result.Contains(Path.GetFileName(first[0]))&&result.Contains("보관"),"the result does not list the kept copy: "+result);
   AllOwnedMatch(o.InstallDir);
   // A second update finds another edit. Names for the next half minute are already taken, as by a second update
   // within the same second: the new copy gets a -N suffix and nothing existing is overwritten.
   File.WriteAllText(readme,"user edit 2",NativeIO.Utf8);
   var now=DateTime.UtcNow;var blockers=new List<string>();
   for(int t=-1;t<=30;t++){string taken=InstallerEngine.KeptName(readme,o.InstallDir,now.AddSeconds(t),0);if(!File.Exists(taken)){File.WriteAllText(taken,"occupied",NativeIO.Utf8);blockers.Add(taken);}}
   try{
    Apply(o);
    var second=KeptCopies(o.InstallDir,"README-install.user-modified-*.md").Where(x=>File.ReadAllText(x)=="user edit 2").ToArray();
    Assert(File.ReadAllText(first[0])=="user edit 1","the first kept copy changed");
    Assert(second.Length==1&&!InstallerEngine.Same(second[0],first[0])&&System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(second[0]),@"^README-install\.user-modified-\d{8}-\d{6}-\d+\.md$"),"the second kept copy is missing or did not move to a free name");
    Assert(blockers.All(b=>File.ReadAllText(b)=="occupied"),"a file with a kept name was overwritten");
    AllOwnedMatch(o.InstallDir);
    // Neither uninstall nor a new installation touches kept copies.
    InstallerEngine.Apply(InstallerEngine.Prepare(new SetupOptions{Operation="uninstall",InstallDir=o.InstallDir}),CancellationToken.None,s=>{});
    Assert(File.ReadAllText(first[0])=="user edit 1"&&File.ReadAllText(second[0])=="user edit 2","uninstall removed or changed a kept copy");
    o.Operation="install";Apply(o);Apply(new SetupOptions{Operation="uninstall",InstallDir=o.InstallDir});
    Assert(File.ReadAllText(first[0])=="user edit 1"&&File.ReadAllText(second[0])=="user edit 2","a later installation touched a kept copy");
   }finally{foreach(var b in blockers)File.Delete(b);}
  });
  Case("rollback-renames-the-kept-file-back",o=>{
   Apply(o);string readme=Path.Combine(o.InstallDir,"README-install.md");File.WriteAllText(readme,"user edit",NativeIO.Utf8);byte[] user=File.ReadAllBytes(readme);
   o.Operation="update";var plan=InstallerEngine.Prepare(o);var cancel=new CancellationTokenSource();int writes=0;bool cancelled=false;
   try{InstallerEngine.Apply(plan,cancel.Token,s=>{if(s.StartsWith("파일 적용")&&++writes==plan.Changes.Count)cancel.Cancel();});}catch(OperationCanceledException){cancelled=true;}
   Assert(cancelled,"the fixture did not fail the update after the files were written");
   Assert(File.ReadAllBytes(readme).SequenceEqual(user),"rollback did not restore the user's file under its own name");
   Assert(KeptCopies(o.InstallDir,"README-install.user-modified-*.md").Length==0&&plan.Kept.Count==0,"rollback left a kept copy behind");
   // The wizard reuses the plan after a failure.
   InstallerEngine.Apply(plan,CancellationToken.None,s=>{});
   var kept=KeptCopies(o.InstallDir,"README-install.user-modified-*.md");Assert(kept.Length==1&&File.ReadAllBytes(kept[0]).SequenceEqual(user),"the reused plan did not keep the user's file");
  });
  Case("uninstall-keeps-modified-files-and-the-folder",o=>{
   Apply(o);string license=Path.Combine(o.InstallDir,"LICENSE");File.AppendAllText(license,"\nuser note",NativeIO.Utf8);byte[] user=File.ReadAllBytes(license);
   var plan=InstallerEngine.Prepare(new SetupOptions{Operation="uninstall",InstallDir=o.InstallDir});Assert(plan.Preview.Contains("보관"),"the uninstall preview does not mention the kept file");
   string result=InstallerEngine.Apply(plan,CancellationToken.None,s=>{});
   Assert(InstallerEngine.State(o.InstallDir)==null,"uninstall did not complete");
   var kept=KeptCopies(o.InstallDir,"LICENSE.user-modified-*");
   Assert(kept.Length==1&&File.ReadAllBytes(kept[0]).SequenceEqual(user),"the user's bytes were not kept");
   Assert(!File.Exists(license)&&!File.Exists(Path.Combine(o.InstallDir,"README-install.md"))&&!Directory.Exists(Path.Combine(o.InstallDir,"extension")),"unmodified owned files remained");
   Assert(Directory.Exists(Path.Combine(o.InstallDir,"data")),"default uninstall removed data");
   Assert(result.Contains(Path.GetFileName(kept[0]))&&result.Contains("설치 폴더를 남겼습니다"),"the result does not list the kept copy: "+result);
   var left=Directory.GetFileSystemEntries(o.InstallDir).Select(Path.GetFileName).OrderBy(x=>x).ToArray();
   Assert(left.Length==2&&left.Contains("data")&&left.Contains(Path.GetFileName(kept[0])),"uninstall left more than data and the kept copy: "+String.Join(", ",left));
  });
  Case("modified-mcp-entry-is-skipped-while-others-update",o=>{
   string a=Path.Combine(o.InstallDir,"profile-a.jsonc"),b=Path.Combine(o.InstallDir,"profile-b.jsonc");Directory.CreateDirectory(o.InstallDir);
   File.WriteAllText(a,"{\"model\":\"test/a\"}",NativeIO.Utf8);File.WriteAllText(b,"{\"model\":\"test/b\"}",NativeIO.Utf8);
   o.Registrations.Add(new McpRecord{Kind="windows",Path=a});o.Registrations.Add(new McpRecord{Kind="windows",Path=b});Apply(o);
   string owned=File.ReadAllText(a);Assert(owned.Contains("browser-bridge.exe"),"fixture entry missing");File.WriteAllText(a,owned.Replace("browser-bridge.exe","user-edited.exe"),NativeIO.Utf8);byte[] edited=File.ReadAllBytes(a);
   var update=new SetupOptions{Operation="update",PackageDir=VersionedPackage("mcp-skip-next","0.1.6-review-mcp",null),InstallDir=o.InstallDir,Start=false,Startup=false};
   var plan=InstallerEngine.Prepare(update);string result=InstallerEngine.Apply(plan,CancellationToken.None,s=>{});var state=InstallerEngine.State(o.InstallDir);
   Assert(state.Version=="0.1.6-review-mcp","the update did not complete");
   Assert(File.ReadAllBytes(a).SequenceEqual(edited),"the modified entry or its file changed");
   Assert(File.ReadAllText(b).Contains(state.CurrentExe.Replace("\\","\\\\")),"the other profile was not updated");
   Assert(plan.Skipped.Count==1&&InstallerEngine.Same(plan.Skipped[0].Item,a)&&result.Contains("profile-a.jsonc")&&result.Contains("건너뛴"),"the modified entry was not reported as skipped: "+result);
   Assert(state.Mcps.Length==2,"the skipped registration was dropped from the record");
   var removal=InstallerEngine.Prepare(new SetupOptions{Operation="uninstall",InstallDir=o.InstallDir});string removed=InstallerEngine.Apply(removal,CancellationToken.None,s=>{});
   Assert(InstallerEngine.State(o.InstallDir)==null,"uninstall did not complete");
   Assert(File.ReadAllBytes(a).SequenceEqual(edited),"uninstall changed the modified entry");
   Assert(!File.ReadAllText(b).Contains("\"browser\"")&&File.ReadAllText(b).Contains("test/b"),"uninstall did not remove the owned entry");
   Assert(removal.Skipped.Any(x=>InstallerEngine.Same(x.Item,a))&&removed.Contains("profile-a.jsonc"),"uninstall did not report the skipped entry: "+removed);
  });
  Case("modified-startup-shortcut",o=>{
   string startup=o.InstallDir+"-startup";o.Startup=true;o.StartupDir=startup;Apply(o);string link=Path.Combine(startup,"AgentBrowser.lnk");
   File.WriteAllBytes(link,File.ReadAllBytes(link).Concat(new byte[]{1,2,3}).ToArray());byte[] user=File.ReadAllBytes(link);string recorded=InstallerEngine.State(o.InstallDir).Startup.Sha256;
   o.Operation="update";
   for(int run=0;run<2;run++){
    var plan=InstallerEngine.Prepare(o);string result=InstallerEngine.Apply(plan,CancellationToken.None,s=>{});var state=InstallerEngine.State(o.InstallDir);
    Assert(File.ReadAllBytes(link).SequenceEqual(user),"update rewrote a modified Startup shortcut");
    Assert(state.Startup!=null&&InstallerEngine.Same(state.Startup.Path,link)&&state.Startup.Sha256==recorded,"the Startup record changed, so the next run would not recognise the modified shortcut");
    Assert(plan.Skipped.Any(x=>InstallerEngine.Same(x.Item,link))&&result.Contains(link),"the shortcut was not reported as skipped: "+result);
   }
   var removal=InstallerEngine.Prepare(new SetupOptions{Operation="uninstall",InstallDir=o.InstallDir});string removed=InstallerEngine.Apply(removal,CancellationToken.None,s=>{});
   Assert(Directory.GetFileSystemEntries(startup).Length==0,"a modified shortcut was left in the Startup folder");
   var kept=KeptCopies(o.InstallDir,"AgentBrowser.user-modified-*.lnk");
   Assert(kept.Length==1&&File.ReadAllBytes(kept[0]).SequenceEqual(user),"the modified shortcut was not kept in the installation folder");
   Assert(removed.Contains(link)&&removed.Contains(Path.GetFileName(kept[0])),"uninstall did not report where the shortcut went: "+removed);
   // An update that turns the Startup shortcut off moves a modified one out of the Startup folder as well.
   File.Delete(kept[0]);o.Operation="install";o.Startup=true;Apply(o);File.WriteAllBytes(link,File.ReadAllBytes(link).Concat(new byte[]{4}).ToArray());user=File.ReadAllBytes(link);
   o.Operation="update";o.Startup=false;var off=InstallerEngine.Prepare(o);string offResult=InstallerEngine.Apply(off,CancellationToken.None,s=>{});
   Assert(!File.Exists(link)&&InstallerEngine.State(o.InstallDir).Startup==null,"turning the Startup shortcut off left the modified shortcut there");
   kept=KeptCopies(o.InstallDir,"AgentBrowser.user-modified-*.lnk");Assert(kept.Length==1&&File.ReadAllBytes(kept[0]).SequenceEqual(user)&&offResult.Contains(Path.GetFileName(kept[0])),"the modified shortcut was not kept: "+offResult);
  });
  Case("a-directory-where-an-owned-file-belongs-still-stops",o=>{
   Apply(o);string readme=Path.Combine(o.InstallDir,"README-install.md");File.Delete(readme);Directory.CreateDirectory(readme);
   try{
    foreach(var operation in new[]{"update","uninstall"}){bool rejected=false;try{InstallerEngine.Prepare(new SetupOptions{Operation=operation,PackageDir=package,InstallDir=o.InstallDir,Start=false,Startup=false});}catch(IOException){rejected=true;}Assert(rejected,operation+" accepted a directory in place of an owned file");}
    bool refused=false;try{BridgeControl.Start(InstallerEngine.State(o.InstallDir));}catch(IOException){refused=true;}Assert(refused,"start accepted a directory in place of an owned file");
   }finally{Directory.Delete(readme);}
  });
  Case("kept-names-are-reserved-in-packages",o=>{
   string reserved=VersionedPackage("kept-name-package","0.1.7-review-kept","extension/notes.user-modified-20260101-000000.js");o.PackageDir=reserved;bool rejected=false;
   try{InstallerEngine.Prepare(o);}catch(IOException){rejected=true;}Assert(rejected,"a package file with a kept-copy name was accepted");
  });
  Case("start-ignores-modified-files-but-not-a-modified-bridge",o=>{
   o.Port=FreePort();Apply(o);var state=InstallerEngine.State(o.InstallDir);string readme=Path.Combine(o.InstallDir,"README-install.md");File.AppendAllText(readme,"\nuser note",NativeIO.Utf8);
   Assert(InstallerEngine.Owned(state).Modified.Any(f=>f.Path=="README-install.md"),"the modified file was not reported");
   BridgeControl.Start(state);Assert(File.Exists(MarkerPath(state))&&Alive(ServePid(state)),"a modified README blocked start");Assert(BridgeControl.Stop(state),"the started Bridge could not be stopped");
   byte[] exe=File.ReadAllBytes(state.CurrentExe);File.WriteAllBytes(state.CurrentExe,exe.Concat(new byte[]{0}).ToArray());
   try{bool refused=false;try{BridgeControl.Start(state);}catch(IOException){refused=true;}Assert(refused&&!File.Exists(MarkerPath(state)),"start launched a modified Bridge executable");}
   finally{File.WriteAllBytes(state.CurrentExe,exe);}
  });
  Case("automatic-path-filter-is-local",o=>{var filter=typeof(Discovery).GetMethod("IsLocalCandidatePath",BindingFlags.Public|BindingFlags.Static);Assert(filter!=null,"automatic discovery has no local path gate");foreach(string path in new[]{@"\\server.invalid\share\opencode.cmd","//server.invalid/share/opencode.exe","relative/opencode.exe",@"C:opencode.exe",@"\\?\UNC\server.invalid\share\opencode.exe"})Assert(!(bool)filter.Invoke(null,new object[]{path}),"remote or relative candidate accepted");Assert((bool)filter.Invoke(null,new object[]{Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System),"opencode.exe")}),"local drive candidate rejected");});
  // A managed start may wait 60 s for OpenCode and up to 35 s more for its MCP; the caller must outlast it.
  Case("a-slow-profile-start-is-not-cut-off",o=>{Apply(o);string statePath=Path.Combine(o.InstallDir,InstallerEngine.StateName),original=File.ReadAllText(statePath),fake=Path.Combine(o.InstallDir,"review-bridge.exe");var state=InstallerEngine.State(o.InstallDir);File.Copy(Assembly.GetExecutingAssembly().Location,fake);state.CurrentExe=fake;state.OwnedFiles=state.OwnedFiles.Concat(new[]{new OwnedFile{Path="review-bridge.exe",Sha256=NativeIO.FileHash(fake)}}).ToArray();NativeIO.WriteText(statePath,NativeIO.Json.Serialize(state));string marker=Path.Combine(state.DataDir,".review-runtime-slow"),runtime=Path.Combine(state.DataDir,"runtime.json"),attempts=Path.Combine(state.DataDir,"restart-attempts.txt");File.WriteAllText(marker,"fixture");File.WriteAllText(runtime,"{\"runtimes\":{\"slow\":{}}}");try{IOException failure=null;try{InstallerEngine.Apply(InstallerEngine.Prepare(new SetupOptions{Operation="uninstall",InstallDir=o.InstallDir}),CancellationToken.None,s=>{});}catch(IOException error){failure=error;}Assert(failure!=null,"the synthetic stop failure must stop the uninstall");Assert(!failure.Message.Contains("일부 복구가 필요합니다"),"a 70-second profile start was cut off during rollback: "+failure.Message);Assert(File.Exists(attempts)&&File.ReadAllLines(attempts).SequenceEqual(new[]{"slow"}),"the slow profile start did not finish");}finally{NativeIO.WriteText(statePath,original);File.Delete(marker);File.Delete(runtime);File.Delete(fake);if(File.Exists(attempts))File.Delete(attempts);}});
  // The wizard's [저장하고 연결 확인] runs the same `runtime start` as recovery and must allow it as long.
  Case("connection-setup-start-allows-a-slow-profile-start",o=>{Apply(o);string statePath=Path.Combine(o.InstallDir,InstallerEngine.StateName),original=File.ReadAllText(statePath),fake=Path.Combine(o.InstallDir,"review-bridge.exe");var state=InstallerEngine.State(o.InstallDir);File.Copy(Assembly.GetExecutingAssembly().Location,fake);state.CurrentExe=fake;state.OwnedFiles=state.OwnedFiles.Concat(new[]{new OwnedFile{Path="review-bridge.exe",Sha256=NativeIO.FileHash(fake)}}).ToArray();NativeIO.WriteText(statePath,NativeIO.Json.Serialize(state));string marker=Path.Combine(state.DataDir,".review-runtime-slow-ready");File.WriteAllText(marker,"100000");try{string message;try{message=ManagedProfile.Start(InstallerEngine.State(o.InstallDir),"slow");}catch(IOException error){message=error.Message;}Assert(message.StartsWith("✓"),"a 100-second profile start was cut off: "+message);}finally{NativeIO.WriteText(statePath,original);File.Delete(marker);File.Delete(fake);}});
  Case("rollback-attempts-every-stopped-profile",o=>{Apply(o);string statePath=Path.Combine(o.InstallDir,InstallerEngine.StateName),original=File.ReadAllText(statePath),fake=Path.Combine(o.InstallDir,"review-bridge.exe");var state=InstallerEngine.State(o.InstallDir);File.Copy(Assembly.GetExecutingAssembly().Location,fake);state.CurrentExe=fake;state.OwnedFiles=state.OwnedFiles.Concat(new[]{new OwnedFile{Path="review-bridge.exe",Sha256=NativeIO.FileHash(fake)}}).ToArray();NativeIO.WriteText(statePath,NativeIO.Json.Serialize(state));string marker=Path.Combine(state.DataDir,".review-runtime-fixture"),runtime=Path.Combine(state.DataDir,"runtime.json");File.WriteAllText(marker,"fixture");File.WriteAllText(runtime,"{\"runtimes\":{\"broken\":{},\"healthy\":{}}}");try{bool failed=false;try{InstallerEngine.Apply(InstallerEngine.Prepare(new SetupOptions{Operation="uninstall",InstallDir=o.InstallDir}),CancellationToken.None,s=>{});}catch(IOException){failed=true;}var attempts=File.ReadAllLines(Path.Combine(state.DataDir,"restart-attempts.txt"));Assert(failed&&attempts.SequenceEqual(new[]{"broken","healthy"}),"rollback skipped a restartable profile after the first failure");}finally{NativeIO.WriteText(statePath,original);File.Delete(marker);File.Delete(runtime);File.Delete(fake);}});
  Case("startup-rejects-data-junction",o=>{Apply(o);var state=InstallerEngine.State(o.InstallDir);string saved=Path.Combine(o.InstallDir,"saved-data"),target=Path.Combine(o.InstallDir,"redirected-data");string bound=Path.GetFullPath(o.InstallDir)+Path.DirectorySeparatorChar;Assert(new[]{state.DataDir,saved,target}.All(p=>Path.GetFullPath(p).StartsWith(bound,StringComparison.OrdinalIgnoreCase)),"fixture move escapes root");Directory.Move(state.DataDir,saved);Directory.CreateDirectory(target);try{var linked=NativeIO.Run(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System),"cmd.exe"),new[]{"/d","/c","mklink","/J",state.DataDir,target},null,null,15000,System.Text.Encoding.Default);Assert(linked.ExitCode==0,"fixture junction creation failed");try{BridgeControl.Start(state);}catch(IOException){}Assert(Directory.GetFileSystemEntries(target).Length==0,"startup wrote private data through a junction");}finally{if(Directory.Exists(state.DataDir)){Assert((File.GetAttributes(state.DataDir)&FileAttributes.ReparsePoint)!=0,"fixture data is no longer a junction");Directory.Delete(state.DataDir);}Directory.Move(saved,state.DataDir);}});
  Case("managed-install-root-is-accepted",o=>{Directory.CreateDirectory(o.InstallDir);var acl=Directory.GetAccessControl(o.InstallDir);byte[] original=acl.GetSecurityDescriptorBinaryForm();acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier("S-1-1-0"),FileSystemRights.Modify,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));Directory.SetAccessControl(o.InstallDir,acl);try{string before=Directory.GetAccessControl(o.InstallDir).GetSecurityDescriptorSddlForm(AccessControlSections.Access);Apply(o);Assert(Directory.GetAccessControl(o.InstallDir).GetSecurityDescriptorSddlForm(AccessControlSections.Access)==before,"managed root ACL changed");}finally{var restore=new DirectorySecurity();restore.SetSecurityDescriptorBinaryForm(original,AccessControlSections.Access);Directory.SetAccessControl(o.InstallDir,restore);}});
  Case("registry-failure-is-returned-warning",o=>{var plan=InstallerEngine.Prepare(o);string relative=@"Software\AgentBrowser\Installations\"+plan.Next.InstallId;using(var existing=Registry.CurrentUser.OpenSubKey(relative))Assert(existing==null,"fixture registry key exists");Directory.CreateDirectory(o.InstallDir);File.WriteAllText(Path.Combine(o.InstallDir,"registry-fixture-id.txt"),plan.Next.InstallId);using(var created=Registry.CurrentUser.CreateSubKey(relative)){}using(var key=Registry.CurrentUser.OpenSubKey(relative,RegistryKeyPermissionCheck.ReadWriteSubTree,RegistryRights.ReadKey|RegistryRights.ChangePermissions)){var original=key.GetAccessControl(AccessControlSections.Access);var denied=new RegistrySecurity();denied.SetSecurityDescriptorBinaryForm(original.GetSecurityDescriptorBinaryForm(),AccessControlSections.Access);denied.AddAccessRule(new RegistryAccessRule(WindowsIdentity.GetCurrent().User,RegistryRights.SetValue,AccessControlType.Deny));key.SetAccessControl(denied);try{string result=InstallerEngine.Apply(plan,CancellationToken.None,s=>{});Assert(result.Contains("설치 완료")&&result.Contains("경고")&&result.Contains("등록"),"committed registry warning disappeared from final result");}finally{original.SetSecurityDescriptorBinaryForm(original.GetSecurityDescriptorBinaryForm(),AccessControlSections.Access);key.SetAccessControl(original);}}});
  Case("discovery-does-not-execute-candidates",o=>{
   string oldPath=Environment.GetEnvironmentVariable("PATH"),marker=Path.Combine(o.InstallDir,"candidate-ran.txt");
   string cmd=Path.Combine(o.InstallDir,"opencode.cmd"),bat=Path.Combine(o.InstallDir,"opencode.bat");
   foreach(string launcher in new[]{cmd,bat})
    File.WriteAllText(launcher,"@echo off\r\nif not \"%~1\"==\"--version\" exit /b 9\r\necho selected>\"%~dp0candidate-ran.txt\"\r\necho "+(launcher==cmd?"opencode v2.4.5":"opencode v2.6.3")+"\r\n",NativeIO.Utf8);
   try{
    Environment.SetEnvironmentVariable("PATH",o.InstallDir);
    var found=Discovery.Find();
    Assert(!File.Exists(marker)&&found.OpenCode.All(x=>x.Version==null),"automatic discovery executed an unselected candidate");
    foreach(string launcher in new[]{cmd,bat}){
     var candidate=found.OpenCode.SingleOrDefault(x=>x.Executable==launcher);
     Assert(candidate!=null,"candidate not enumerated: "+Path.GetExtension(launcher));
     Assert(Discovery.Version(candidate)==(launcher==cmd?"2.4.5":"2.6.3")&&File.Exists(marker),"explicit candidate probe did not run");
     File.Delete(marker);
    }
   }finally{Environment.SetEnvironmentVariable("PATH",oldPath);}
  });
  Case("created-mcp-inner-comments",o=>{string path=Path.Combine(o.InstallDir,"settings.jsonc");o.Registrations.Add(new McpRecord{Kind="windows",Path=path});Apply(o);string original=File.ReadAllText(path);string commented=System.Text.RegularExpressions.Regex.Replace(original,"(\"mcp\"\\s*:\\s*\\{)","$1\n// keep inside mcp\n");Assert(commented!=original,"comment fixture missing MCP");File.WriteAllText(path,commented,NativeIO.Utf8);InstallerEngine.Apply(InstallerEngine.Prepare(new SetupOptions{Operation="uninstall",InstallDir=o.InstallDir}),CancellationToken.None,s=>{});Assert(File.Exists(path)&&File.ReadAllText(path).Contains("// keep inside mcp"),"uninstall removed an inner user comment");Assert(Jsonc.Minify(File.ReadAllText(path))=="{}","owned registration remained");});
  Case("cancel-during-bridge-start",o=>{var listener=new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback,0);listener.Start();o.Port=((System.Net.IPEndPoint)listener.LocalEndpoint).Port;listener.Stop();o.Start=true;var cancel=new CancellationTokenSource();bool cancelled=false;try{InstallerEngine.Apply(InstallerEngine.Prepare(o),cancel.Token,s=>{if(s.StartsWith("Bridge "))cancel.Cancel();});}catch(OperationCanceledException){cancelled=true;}Assert(cancelled&&InstallerEngine.State(o.InstallDir)==null,"startup cancellation was committed as success");string pidPath=Path.Combine(o.InstallDir,"data","serve.pid");if(File.Exists(pidPath)){int pid=Int32.Parse(File.ReadAllText(pidPath));bool alive=false;try{using(var p=Process.GetProcessById(pid))alive=!p.HasExited;}catch(ArgumentException){}Assert(!alive,"cancelled startup child remains alive");}});
  Case("startup-owner-process-exit",o=>{
   var listener=new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback,0);listener.Start();o.Port=((System.Net.IPEndPoint)listener.LocalEndpoint).Port;listener.Stop();Apply(o);var state=InstallerEngine.State(o.InstallDir);string signal=Path.Combine(o.InstallDir,"owner-ready.txt");
   using(var owner=Process.Start(new ProcessStartInfo(Assembly.GetExecutingAssembly().Location,"--startup-owner-fixture "+NativeIO.Quote(o.InstallDir)+" "+NativeIO.Quote(signal)){UseShellExecute=false,CreateNoWindow=true})){
    try{var timer=Stopwatch.StartNew();while(!File.Exists(signal)&&!owner.HasExited&&timer.ElapsedMilliseconds<25000)Thread.Sleep(50);Assert(File.Exists(signal),"owned startup worker did not become ready");int pid=Int32.Parse(File.ReadAllText(Path.Combine(state.DataDir,"serve.pid")));using(var child=Process.GetProcessById(pid)){Assert(String.Equals(child.MainModule.FileName,state.CurrentExe,StringComparison.OrdinalIgnoreCase),"unexpected fixture child");owner.Kill();owner.WaitForExit(5000);bool stopped=child.WaitForExit(5000);if(!stopped){child.Kill();child.WaitForExit(5000);}Assert(stopped,"startup child survived owner termination");}}
    finally{if(!owner.HasExited){owner.Kill();owner.WaitForExit(5000);}}
   }
  });
  Case("startup-pid-publication-failure",o=>{
   var tcp=new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback,0);tcp.Start();o.Port=((System.Net.IPEndPoint)tcp.LocalEndpoint).Port;tcp.Stop();o.Start=true;
   var plan=InstallerEngine.Prepare(o);string exe=plan.Next.CurrentExe;DateTime started=DateTime.UtcNow.AddSeconds(-1);bool rejected=false;int live=0;
   try{try{InstallerEngine.Apply(plan,CancellationToken.None,s=>{if(s.StartsWith("Bridge "))Directory.CreateDirectory(Path.Combine(o.InstallDir,"data","serve.pid"));});}catch{rejected=true;}
    using(var query=new ManagementObjectSearcher("SELECT ProcessId,ExecutablePath,CreationDate FROM Win32_Process WHERE Name='browser-bridge.exe'"))foreach(ManagementObject item in query.Get())using(item){if(!String.Equals(item["ExecutablePath"] as string,exe,StringComparison.OrdinalIgnoreCase))continue;DateTime created=ManagementDateTimeConverter.ToDateTime((string)item["CreationDate"]).ToUniversalTime();if(created<started)continue;live++;using(var process=Process.GetProcessById(Convert.ToInt32(item["ProcessId"]))){Assert(Math.Abs((process.StartTime.ToUniversalTime()-created).TotalMilliseconds)<2,"fixture child identity changed");process.Kill();process.WaitForExit(5000);}}
    Assert(rejected&&live==0,"post-start PID failure left "+live+" owned child process(es)");
   }finally{string marker=Path.Combine(o.InstallDir,"data","serve.pid");if(Directory.Exists(marker))Directory.Delete(marker);}
  });

  Case("managed-install-ancestor",o=>{string parent=o.InstallDir,child=Path.Combine(parent,"nested");InstallerEngine.PrivateDirectory(child);var acl=Directory.GetAccessControl(parent);byte[] original=acl.GetSecurityDescriptorBinaryForm();acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier("S-1-1-0"),FileSystemRights.DeleteSubdirectoriesAndFiles,AccessControlType.Allow));Directory.SetAccessControl(parent,acl);try{InstallerEngine.Root(child);}finally{var restore=new DirectorySecurity();restore.SetSecurityDescriptorBinaryForm(original,AccessControlSections.Access);Directory.SetAccessControl(parent,restore);}});
  Case("command-output-decoding-never-throws",o=>{
   string listing="Ubuntu\r\n우분투\r\n";var utf16=System.Text.Encoding.Unicode;
   Assert(NativeIO.DecodeOutput(utf16.GetBytes(listing),utf16)==listing,"UTF-16LE wsl --list was not decoded");
   Assert(NativeIO.DecodeOutput(NativeIO.Utf8.GetBytes(listing),utf16)==listing,"WSL_UTF8=1 wsl --list was decoded as UTF-16");
   Assert(NativeIO.DecodeOutput(utf16.GetPreamble().Concat(utf16.GetBytes(listing)).ToArray(),null)==listing,"UTF-16 byte order mark was kept or misread");
   Assert(NativeIO.DecodeOutput(new byte[]{0xEF,0xBB,0xBF}.Concat(NativeIO.Utf8.GetBytes(listing)).ToArray(),utf16)==listing,"UTF-8 byte order mark was kept or misread");
   Assert(NativeIO.DecodeOutput(utf16.GetBytes("There is no distribution with the supplied name.\r\n"),null).StartsWith("There is no distribution"),"a UTF-16LE wsl.exe message was read as UTF-8");
   Assert(NativeIO.DecodeOutput(NativeIO.Utf8.GetBytes("USER\tsynthetic\nHOME\t/home/사용자\n"),null)=="USER\tsynthetic\nHOME\t/home/사용자\n","UTF-8 --exec output changed");
   string lenient=NativeIO.DecodeOutput(new byte[]{0x41,0xFF,0x42},null);Assert(lenient.StartsWith("A")&&lenient.EndsWith("B"),"invalid UTF-8 output threw or lost its readable part");
   Assert(NativeIO.DecodeOutput(new byte[0],null)==""&&NativeIO.DecodeOutput(System.Text.Encoding.ASCII.GetBytes("1.18.29\r\n"),System.Text.Encoding.Default)=="1.18.29\r\n","empty or cmd output changed");
   // End to end: bytes that are not valid UTF-8 no longer fail the command capture.
   string script=Path.Combine(o.InstallDir,"invalid-output.cmd");File.WriteAllBytes(script,System.Text.Encoding.ASCII.GetBytes("@echo off\r\necho A").Concat(new byte[]{0xFF}).Concat(System.Text.Encoding.ASCII.GetBytes("B\r\n")).ToArray());
   var captured=NativeIO.Run(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System),"cmd.exe"),new[]{"/d","/c",script},null,null,15000);
   Assert(captured.ExitCode==0&&captured.Output.StartsWith("A")&&captured.Output.EndsWith("B"),"capturing non-UTF-8 output failed: "+captured.Output);
  });
  Case("mapped-network-drive-policy",o=>{bool rejected=false;try{InstallerEngine.RequireLocalInstallDrive(DriveType.Network);}catch(IOException){rejected=true;}Assert(rejected,"mapped network drive type accepted");InstallerEngine.RequireLocalInstallDrive(DriveType.Fixed);});
  Case("relative-wsl-executable-contract",o=>{bool rejected=false;try{ManagedProfile.ValidateWslPaths(new OpenCodeCandidate{Kind="wsl",Distribution="Ubuntu",Executable="opencode"},"/tmp");}catch(IOException){rejected=true;}Assert(rejected,"relative WSL executable accepted by confirmation");ManagedProfile.ValidateWslPaths(new OpenCodeCandidate{Kind="wsl",Distribution="Ubuntu",Executable="/opt/opencode"},"/tmp");});
  Case("package-captured-bytes-verified",o=>{string path=Path.Combine(o.InstallDir,"captured.js");File.WriteAllText(path,"original",NativeIO.Utf8);var file=new OwnedFile{Path="captured.js",Sha256=NativeIO.FileHash(path)};File.WriteAllText(path,"changed after manifest validation",NativeIO.Utf8);bool rejected=false;try{InstallerEngine.CapturePackageFile(o.InstallDir,file);}catch(IOException){rejected=true;}Assert(rejected,"changed bytes were captured under the original manifest hash");});
  foreach(bool enabled in new[]{false,true})Case("form-restores-startup-"+enabled,o=>{o.Startup=enabled;o.StartupDir=Path.Combine(o.InstallDir,"custom-startup");Apply(o);using(var form=new SetupForm(new[]{"--no-discover","--install-dir",o.InstallDir,"--startup-dir",Path.Combine(o.InstallDir,"wrong-default")})){typeof(SetupForm).GetMethod("LoadState",BindingFlags.NonPublic|BindingFlags.Instance).Invoke(form,null);var box=(System.Windows.Forms.CheckBox)form.Controls.Find("EnableStartup",true).Single();var path=(System.Windows.Forms.TextBox)form.Controls.Find("StartupFolder",true).Single();Assert(box.Checked==enabled,"loading the installation changed startup preference");if(enabled)Assert(path.Text==o.StartupDir,"loading the installation changed its owned Startup folder");}});
  Case("stop-clears-already-exited-owned-marker",o=>{var listener=new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback,0);listener.Start();o.Port=((System.Net.IPEndPoint)listener.LocalEndpoint).Port;listener.Stop();Apply(o);var state=InstallerEngine.State(o.InstallDir);BridgeControl.Start(state);string path=Path.Combine(state.DataDir,".installer-bridge-process.json");var marker=InstallerEngine.Read<Dictionary<string,object>>(path);using(var child=Process.GetProcessById(Convert.ToInt32(marker["Pid"]))){Assert(String.Equals(child.MainModule.FileName,state.CurrentExe,StringComparison.OrdinalIgnoreCase),"unexpected fixture process");child.Kill();Assert(child.WaitForExit(5000),"fixture child did not exit");}Assert(!BridgeControl.Stop(state),"already exited Bridge reported as live");Assert(!File.Exists(path),"already exited owned marker still blocks version rollback");});
  Case("stale-marker-reused-pid-is-not-running",o=>{
   var listener=new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback,0);listener.Start();o.Port=((System.Net.IPEndPoint)listener.LocalEndpoint).Port;listener.Stop();Apply(o);var state=InstallerEngine.State(o.InstallDir);string path=Path.Combine(state.DataDir,".installer-bridge-process.json");
   using(var unrelated=Process.Start(new ProcessStartInfo(Assembly.GetExecutingAssembly().Location,"--hold"){UseShellExecute=false,CreateNoWindow=true})){
    try{
     // PID 4 is the System process: Win32_Process reports no ExecutablePath for it.
     foreach(int pid in new[]{unrelated.Id,4}){
      Action stale=()=>NativeIO.WriteText(path,NativeIO.Json.Serialize(new {Product=InstallerEngine.Product,InstallId=state.InstallId,Pid=pid,Executable=state.CurrentExe,Port=state.Port,CreatedAt=DateTime.UtcNow.ToString("o")}));
      stale();Assert(!BridgeControl.Stop(state),"a reused PID was reported as the owned Bridge");Assert(!File.Exists(path),"stale marker was not cleaned up by stop");
      stale();BridgeControl.Start(state);var started=InstallerEngine.Read<Dictionary<string,object>>(path);Assert(Convert.ToInt32(started["Pid"])!=pid,"start kept the stale marker");
      Assert(BridgeControl.Stop(state),"Bridge started over a stale marker could not be stopped");
      stale();o.Operation="update";Apply(o);Assert(InstallerEngine.State(o.InstallDir)!=null,"update was blocked by a stale marker");o.Operation="install";
      unrelated.Refresh();Assert(!unrelated.HasExited,"an unrelated process was terminated");
     }
     NativeIO.WriteText(path,NativeIO.Json.Serialize(new {Product=InstallerEngine.Product,InstallId=state.InstallId,Pid=unrelated.Id,Executable=state.CurrentExe,Port=state.Port,CreatedAt=DateTime.UtcNow.ToString("o")}));
     InstallerEngine.Apply(InstallerEngine.Prepare(new SetupOptions{Operation="uninstall",InstallDir=o.InstallDir}),CancellationToken.None,s=>{});
     Assert(InstallerEngine.State(o.InstallDir)==null&&!File.Exists(path),"uninstall was blocked by a stale marker");
     unrelated.Refresh();Assert(!unrelated.HasExited,"uninstall terminated an unrelated process");
     // A marker of another installation is still refused.
     Apply(o);state=InstallerEngine.State(o.InstallDir);
     NativeIO.WriteText(path,NativeIO.Json.Serialize(new {Product=InstallerEngine.Product,InstallId=new String('0',32),Pid=unrelated.Id,Executable=state.CurrentExe,Port=state.Port,CreatedAt=DateTime.UtcNow.ToString("o")}));
     bool refused=false;try{BridgeControl.Stop(state);}catch(IOException){refused=true;}Assert(refused&&File.Exists(path),"a marker of another installation was accepted");File.Delete(path);
    }finally{if(!unrelated.HasExited){unrelated.Kill();unrelated.WaitForExit(5000);}}
   }
  });
  // Windows reports some processes with a \\?\ image path (a console host, for one). That must neither
  // make every executable look unverifiable nor hide a process running from the app folder.
  Case("a-long-path-prefixed-process-is-read-like-any-other",o=>{Apply(o);var state=InstallerEngine.State(o.InstallDir);
   Assert(InstallerEngine.ProcessImage(@"\\?\C:\Windows\System32\conhost.exe")==@"C:\Windows\System32\conhost.exe","a long-path-prefixed drive path was not read as a plain path");
   Assert(InstallerEngine.ProcessImage(@"\\?\UNC\server\share\x.exe")==@"\\server\share\x.exe","a long-path-prefixed UNC path was not read as a UNC path");
   Assert(InstallerEngine.ProcessImage(null)==null&&InstallerEngine.ProcessImage(@"\Device\HarddiskVolume3\x.exe:bad")==null,"an unreadable image path was not reported as unknown");
   string holder=Path.Combine(Path.GetDirectoryName(state.CurrentExe),"prefixed-holder.exe");File.Copy(Assembly.GetExecutingAssembly().Location,holder);
   try{
    using(var running=Process.Start(new ProcessStartInfo(@"\\?\"+holder,"--hold"){UseShellExecute=false,CreateNoWindow=true})){
     try{
      string reported=null;using(var query=new ManagementObjectSearcher("SELECT ExecutablePath FROM Win32_Process WHERE ProcessId="+running.Id))foreach(ManagementObject process in query.Get())using(process)reported=process["ExecutablePath"] as string;
      Assert(reported!=null&&reported.StartsWith(@"\\?\"),"the test process is not reported with the prefix: "+reported);
      var referenced=BridgeControl.ReferencedAppDirectories(state);
      Assert(referenced!=null,"one prefixed process made every executable unverifiable");
      Assert(referenced.Contains(Path.GetDirectoryName(state.CurrentExe)),"a prefixed process in the app folder was not seen as using it");
     }finally{if(!running.HasExited){running.Kill();running.WaitForExit(5000);}}
    }
   }finally{for(int attempt=0;;attempt++){try{File.Delete(holder);break;}catch(Exception){if(attempt>=50)throw;Thread.Sleep(100);}}}
  });
  Case("update-prunes-obsolete-owned-files",o=>{
   string a=VersionedPackage("prune-package-a","0.9.1-prune","extension/assets/index-old.js"),b=VersionedPackage("prune-package-b","0.9.2-prune","extension/assets/index-new.js"),c=VersionedPackage("prune-package-c","0.9.3-prune",null),d=VersionedPackage("prune-package-d","0.9.4-prune",null);
   o.PackageDir=a;Apply(o);var first=InstallerEngine.State(o.InstallDir);
   string oldAsset=Path.Combine(o.InstallDir,"extension","assets","index-old.js"),userFile=Path.Combine(o.InstallDir,"extension","assets","user-note.txt");File.WriteAllText(userFile,"mine");
   o.Operation="update";o.PackageDir=b;
   // A cancelled update restores what the cleanup removed.
   var plan=InstallerEngine.Prepare(o);Assert(plan.Prune.Any(f=>f.Path=="extension/assets/index-old.js"),"obsolete asset is not planned for cleanup");
   var cancel=new CancellationTokenSource();int writes=0;bool cancelled=false;
   try{InstallerEngine.Apply(plan,cancel.Token,s=>{if(s.StartsWith("파일 적용")&&++writes==plan.Changes.Count)cancel.Cancel();});}catch(OperationCanceledException){cancelled=true;}
   Assert(cancelled&&File.Exists(oldAsset)&&InstallerEngine.State(o.InstallDir).Version==first.Version,"cancelled update did not restore a cleaned-up file");
   Apply(o);var second=InstallerEngine.State(o.InstallDir);
   Assert(!File.Exists(oldAsset)&&!second.OwnedFiles.Any(f=>f.Path=="extension/assets/index-old.js"),"obsolete owned asset was left behind");
   Assert(File.Exists(Path.Combine(o.InstallDir,"extension","assets","index-new.js"))&&File.ReadAllText(userFile)=="mine","cleanup touched a current or user file");
   Assert(File.Exists(first.CurrentExe)&&second.OwnedFiles.Any(f=>InstallerEngine.Same(NativeIO.SafePath(o.InstallDir,f.Path),first.CurrentExe)),"previous executable was not kept");
   // An old executable folder that is in use stays, even when it is neither current nor previous.
   string holder=Path.Combine(Path.GetDirectoryName(first.CurrentExe),"holder.exe");File.Copy(Assembly.GetExecutingAssembly().Location,holder);
   using(var running=Process.Start(new ProcessStartInfo(holder,"--hold"){UseShellExecute=false,CreateNoWindow=true})){
    try{o.PackageDir=c;Apply(o);Assert(File.Exists(first.CurrentExe)&&File.Exists(second.CurrentExe),"an executable folder in use, or the previous version, was removed");}
    finally{if(!running.HasExited){running.Kill();running.WaitForExit(5000);}}
   }
   for(int attempt=0;;attempt++){try{File.Delete(holder);break;}catch(Exception){if(attempt>=50)throw;Thread.Sleep(100);}}
   var third=InstallerEngine.State(o.InstallDir);string runtime=Path.Combine(third.DataDir,"runtime.json");
   try{
    File.WriteAllText(runtime,NativeIO.Json.Serialize(new {profiles=new Dictionary<string,object>{{"ext",new{kind="external"}}},runtimes=new Dictionary<string,object>{{"ext",new{baseUrl="https://external.invalid",bridgeExecutable=first.CurrentExe}}}}));
    var referenced=BridgeControl.ReferencedAppDirectories(third);Assert(referenced!=null&&referenced.Contains(Path.GetDirectoryName(first.CurrentExe)),"an executable recorded by runtime.json is not protected");
    File.WriteAllText(runtime,"{\"profiles\":{},\"runtimes\":{\"managed\":{}}}");Assert(BridgeControl.ReferencedAppDirectories(third)==null,"an unverifiable runtime record did not keep every executable");
    File.WriteAllText(runtime,"{ broken");Assert(BridgeControl.ReferencedAppDirectories(third)==null,"unreadable runtime data did not keep every executable");
   }finally{File.Delete(runtime);}
   o.PackageDir=d;Apply(o);var fourth=InstallerEngine.State(o.InstallDir);
   Assert(!File.Exists(first.CurrentExe)&&!Directory.Exists(Path.GetDirectoryName(first.CurrentExe))&&!File.Exists(second.CurrentExe),"unused old executables were left behind");
   Assert(File.Exists(third.CurrentExe)&&File.Exists(fourth.CurrentExe)&&File.Exists(third.SetupExe),"current or previous executable was removed");
   Assert(!fourth.OwnedFiles.Any(f=>InstallerEngine.Same(NativeIO.SafePath(o.InstallDir,f.Path),first.CurrentExe)),"a removed executable is still recorded as owned");
   // Reapplying the same version removes nothing under app.
   Apply(o);Assert(File.Exists(third.CurrentExe),"reapplying the same version removed the previous executable");
  });
  Case("interrupted-setup-can-be-run-again",o=>{
   // Setup writes its record last: without it the folder is as if the first run had been cut off just before.
   Apply(o);string id=InstallerEngine.State(o.InstallDir).InstallId;File.Delete(Path.Combine(o.InstallDir,InstallerEngine.StateName));
   Apply(o);Assert(InstallerEngine.State(o.InstallDir).InstallId==id,"the second run did not continue the first one");AllOwnedMatch(o.InstallDir);
   o.Operation="update";o.PackageDir=VersionedPackage("interrupted-next-package","0.1.8-review-interrupted",null);
   string shipped=Path.Combine(o.PackageDir,"browser-bridge.exe"),left=Path.Combine(o.InstallDir,"app","0.1.8-review-interrupted-"+NativeIO.FileHash(shipped).Substring(0,12),"browser-bridge.exe");
   Directory.CreateDirectory(Path.GetDirectoryName(left));File.WriteAllText(left,"a file of someone else");
   string refusal=null;try{InstallerEngine.Prepare(o);}catch(IOException e){refusal=e.Message;}
   Assert(refusal!=null&&refusal.Contains("unowned file")&&File.ReadAllText(left)=="a file of someone else","a foreign file was accepted");
   File.Copy(shipped,left,true);Apply(o);var state=InstallerEngine.State(o.InstallDir);
   Assert(state.Version=="0.1.8-review-interrupted"&&InstallerEngine.Same(state.CurrentExe,left),"the update did not take over its own file");
   AllOwnedMatch(o.InstallDir);Assert(state.OwnedFiles.Any(f=>InstallerEngine.Same(NativeIO.SafePath(o.InstallDir,f.Path),left)),"the file that was taken over is not recorded as owned");
  });
  Case("cancel-version-update-restores-old-bridge",o=>{
   var listener=new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback,0);listener.Start();o.Port=((System.Net.IPEndPoint)listener.LocalEndpoint).Port;listener.Stop();o.Start=true;Apply(o);var old=InstallerEngine.State(o.InstallDir);string nextPackage=Path.Combine(root,"changed-version-package");Directory.CreateDirectory(nextPackage);var manifest=InstallerEngine.Read<PackageManifest>(Path.Combine(package,"package-manifest.json"));foreach(var file in manifest.Files){string dest=NativeIO.SafePath(nextPackage,file.Path);Directory.CreateDirectory(Path.GetDirectoryName(dest));File.Copy(NativeIO.SafePath(package,file.Path),dest);}manifest.Version="0.1.5-review-next";string extensionPath=Path.Combine(nextPackage,"extension","manifest.json");var extension=InstallerEngine.Read<Dictionary<string,object>>(extensionPath);extension["version"]=manifest.Version;NativeIO.WriteText(extensionPath,NativeIO.Json.Serialize(extension));manifest.Files.Single(f=>f.Path=="extension/manifest.json").Sha256=NativeIO.FileHash(extensionPath);NativeIO.WriteText(Path.Combine(nextPackage,"package-manifest.json"),NativeIO.Json.Serialize(manifest));o.PackageDir=nextPackage;o.Operation="update";var cancel=new CancellationTokenSource();bool cancelled=false;string error=null;
   try{try{InstallerEngine.Apply(InstallerEngine.Prepare(o),cancel.Token,msg=>{if(msg.StartsWith("Bridge "))cancel.Cancel();});}catch(OperationCanceledException){cancelled=true;}catch(Exception e){error=e.Message;}
    Assert(cancelled,"version update cancellation did not restore the old Bridge: "+error);var restored=InstallerEngine.State(o.InstallDir);Assert(restored.Version==old.Version,"old version not restored");var marker=InstallerEngine.Read<Dictionary<string,object>>(Path.Combine(old.DataDir,".installer-bridge-process.json"));Assert((string)marker["Executable"]==old.CurrentExe,"old executable ownership marker not restored");using(var process=Process.GetProcessById(Convert.ToInt32(marker["Pid"])))Assert(!process.HasExited&&String.Equals(process.MainModule.FileName,old.CurrentExe,StringComparison.OrdinalIgnoreCase),"old Bridge did not restart");
   }finally{string path=Path.Combine(old.DataDir,".installer-bridge-process.json");if(File.Exists(path)){var marker=InstallerEngine.Read<Dictionary<string,object>>(path);if((string)marker["InstallId"]==old.InstallId&&(string)marker["Executable"]!=old.CurrentExe){bool dead=false;try{using(var process=Process.GetProcessById(Convert.ToInt32(marker["Pid"])))dead=process.HasExited;}catch(ArgumentException){dead=true;}if(dead)File.Delete(path);}}}
  });

  Case("missing-mcp-preview-recreation",o=>{string path=Path.Combine(o.InstallDir,"settings.jsonc");o.Registrations.Add(new McpRecord{Kind="windows",Path=path});Apply(o);byte[] original=File.ReadAllBytes(path);File.Delete(path);var plan=InstallerEngine.Prepare(new SetupOptions{Operation="uninstall",InstallDir=o.InstallDir});File.WriteAllBytes(path,original);bool rejected=false;try{InstallerEngine.Apply(plan,CancellationToken.None,msg=>{});}catch(IOException){rejected=true;}Assert(rejected&&InstallerEngine.State(o.InstallDir)!=null&&File.ReadAllBytes(path).SequenceEqual(original),"recreated settings were not detected before uninstall");});
  foreach(bool exitedMarker in new[]{false,true})Case("missing-bridge-empty-runtimes-"+exitedMarker,o=>{Apply(o);var state=InstallerEngine.State(o.InstallDir);string runtime=Path.Combine(state.DataDir,"runtime.json");File.WriteAllText(runtime,"{\"profiles\":{\"saved\":{}},\"runtimes\":{}}");if(exitedMarker){using(var child=Process.Start(new ProcessStartInfo(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System),"cmd.exe"),"/d /c exit 0"){UseShellExecute=false,CreateNoWindow=true})){int pid=child.Id;child.WaitForExit();NativeIO.WriteText(Path.Combine(state.DataDir,".installer-bridge-process.json"),NativeIO.Json.Serialize(new {Product=InstallerEngine.Product,InstallId=state.InstallId,Pid=pid,Executable=state.CurrentExe,Port=state.Port,CreatedAt=DateTime.UtcNow.ToString("o")}));}}byte[] exe=File.ReadAllBytes(state.CurrentExe);File.Delete(state.CurrentExe);try{InstallerEngine.Apply(InstallerEngine.Prepare(new SetupOptions{Operation="uninstall",InstallDir=o.InstallDir}),CancellationToken.None,msg=>{});Assert(InstallerEngine.State(o.InstallDir)==null&&File.Exists(runtime),"missing executable blocked safe removal or removed saved profiles");}finally{if(InstallerEngine.State(o.InstallDir)!=null)File.WriteAllBytes(state.CurrentExe,exe);File.Delete(runtime);}});
  Case("missing-bridge-active-runtime-retained",o=>{Apply(o);var state=InstallerEngine.State(o.InstallDir);string runtime=Path.Combine(state.DataDir,"runtime.json");File.WriteAllText(runtime,"{\"profiles\":{},\"runtimes\":{\"managed\":{}}}");byte[] exe=File.ReadAllBytes(state.CurrentExe);File.Delete(state.CurrentExe);try{bool rejected=false;try{InstallerEngine.Apply(InstallerEngine.Prepare(new SetupOptions{Operation="uninstall",InstallDir=o.InstallDir}),CancellationToken.None,msg=>{});}catch(IOException){rejected=true;}Assert(rejected&&InstallerEngine.State(o.InstallDir)!=null,"unverified managed runtime was abandoned");}finally{File.WriteAllBytes(state.CurrentExe,exe);File.Delete(runtime);}});
  Case("remove-ignores-disabled-registration",o=>{Apply(o);using(var form=new SetupForm(new[]{"--no-discover","--install-dir",o.InstallDir})){var register=(System.Windows.Forms.CheckBox)form.Controls.Find("RegisterMcp",true).Single();register.Checked=true;var operation=(System.Windows.Forms.ComboBox)form.Controls.Find("Operation",true).Single();operation.SelectedIndex=2;Assert(!register.Enabled,"Remove did not disable registration");var task=(System.Threading.Tasks.Task)typeof(SetupForm).GetMethod("Prepare",BindingFlags.NonPublic|BindingFlags.Instance).Invoke(form,null);var timer=Stopwatch.StartNew();while(!task.IsCompleted&&timer.ElapsedMilliseconds<15000){System.Windows.Forms.Application.DoEvents();Thread.Sleep(10);}Assert(task.IsCompleted,"uninstall preview did not finish");task.GetAwaiter().GetResult();var plan=(InstallPlan)typeof(SetupForm).GetField("plan",BindingFlags.NonPublic|BindingFlags.Instance).GetValue(form);Assert(plan!=null&&plan.Next==null,"disabled checked registration blocked uninstall preview");}});
  Case("native-package-extension-version",o=>{string versionSource=Path.Combine(o.InstallDir,"package");Directory.CreateDirectory(versionSource);var manifest=InstallerEngine.Read<PackageManifest>(Path.Combine(package,"package-manifest.json"));foreach(var file in manifest.Files){string path=NativeIO.SafePath(versionSource,file.Path);Directory.CreateDirectory(Path.GetDirectoryName(path));File.Copy(NativeIO.SafePath(package,file.Path),path);}var extensionFile=manifest.Files.Single(f=>f.Path=="extension/manifest.json");string extensionPath=NativeIO.SafePath(versionSource,extensionFile.Path);var extension=InstallerEngine.Read<Dictionary<string,object>>(extensionPath);extension["version"]="99.0.0";NativeIO.WriteText(extensionPath,NativeIO.Json.Serialize(extension));extensionFile.Sha256=NativeIO.FileHash(extensionPath);NativeIO.WriteText(Path.Combine(versionSource,"package-manifest.json"),NativeIO.Json.Serialize(manifest));o.PackageDir=versionSource;o.InstallDir=Path.Combine(root,"version-reject-dest");bool rejected=false;try{InstallerEngine.Prepare(o);}catch(IOException){rejected=true;}Assert(rejected,"native verifier accepted different extension and package versions");});

  Case("data-directory-preserves-managed-owner",o=>{var acl=new DirectorySecurity();acl.SetOwner(new SecurityIdentifier("S-1-5-21-1-2-3-1001"));acl.AddAccessRule(new FileSystemAccessRule(WindowsIdentity.GetCurrent().User,FileSystemRights.FullControl,AccessControlType.Allow));var protectedAcl=InstallerEngine.PrivateAcl(acl);Assert(protectedAcl.GetOwner(typeof(SecurityIdentifier)).Value=="S-1-5-21-1-2-3-1001","data protection changed the managed owner");});
  Case("maintenance-cache-managed-ancestor",o=>{var acl=Directory.GetAccessControl(o.InstallDir);byte[] original=acl.GetSecurityDescriptorBinaryForm();acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier("S-1-1-0"),FileSystemRights.DeleteSubdirectoriesAndFiles,AccessControlType.Allow));Directory.SetAccessControl(o.InstallDir,acl);try{Program.PrepareMaintenanceCache(Path.Combine(o.InstallDir,"cache"));}finally{var restore=new DirectorySecurity();restore.SetSecurityDescriptorBinaryForm(original,AccessControlSections.Access);Directory.SetAccessControl(o.InstallDir,restore);}});
  Case("automatic-discovery-rejects-local-junction",o=>{string target=Path.Combine(o.InstallDir,"target"),link=Path.Combine(o.InstallDir,"linked"),oldPath=Environment.GetEnvironmentVariable("PATH");Directory.CreateDirectory(target);File.WriteAllText(Path.Combine(target,"opencode.cmd"),"@echo off\r\necho 1.18.29\r\n");var result=NativeIO.Run(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System),"cmd.exe"),new[]{"/d","/c","mklink","/J",link,target},null,null,15000,System.Text.Encoding.Default);Assert(result.ExitCode==0,"junction fixture failed");try{Environment.SetEnvironmentVariable("PATH",link);var found=Discovery.Find();Assert(!found.OpenCode.Any(c=>c.Executable.StartsWith(link+"\\",StringComparison.OrdinalIgnoreCase)),"automatic discovery followed a reparse candidate");}finally{Environment.SetEnvironmentVariable("PATH",oldPath);Assert((File.GetAttributes(link)&FileAttributes.ReparsePoint)!=0,"fixture link changed");Directory.Delete(link);}});
  Case("relative-windows-path-never-executes",o=>{Apply(o);string fixture=Path.Combine(o.InstallDir,"opencode.exe"),marker=Path.Combine(o.InstallDir,"version-ran.txt"),oldPath=Environment.GetEnvironmentVariable("PATH"),oldProbe=Environment.GetEnvironmentVariable("AGENT_BROWSER_REVIEW_PROBE");File.Copy(Assembly.GetExecutingAssembly().Location,fixture);try{Environment.SetEnvironmentVariable("PATH",o.InstallDir+";"+oldPath);Environment.SetEnvironmentVariable("AGENT_BROWSER_REVIEW_PROBE",marker);bool rejected=false;try{ManagedProfile.Prepare(InstallerEngine.State(o.InstallDir),new OpenCodeCandidate{Kind="windows",Executable="opencode.exe"},"relative-windows","Relative Windows",o.InstallDir);}catch(IOException){rejected=true;}Assert(rejected&&!File.Exists(marker),"relative Windows version probe executed before rejection");var selected=ManagedProfile.Prepare(InstallerEngine.State(o.InstallDir),new OpenCodeCandidate{Kind="windows",Executable=fixture},"absolute-windows","Absolute Windows",o.InstallDir);Assert(File.Exists(marker)&&(string)selected["executable"]==fixture,"explicit valid Windows profile could not be prepared");}finally{Environment.SetEnvironmentVariable("PATH",oldPath);Environment.SetEnvironmentVariable("AGENT_BROWSER_REVIEW_PROBE",oldProbe);}});  Case("unmarked-serve-is-adopted-stopped-updated-removed",o=>{
   o.Port=FreePort();o.Start=true;Apply(o);var state=InstallerEngine.State(o.InstallDir);
   int pid=Unmarked(state);
   Assert(BridgeControl.Stop(state),"an unmarked serve of this installation was not stopped");
   Assert(!Alive(pid),"Stop reported success but the serve is still running");
   pid=Unmarked(state);BridgeControl.Start(state);
   Assert(File.Exists(MarkerPath(state))&&Convert.ToInt32(InstallerEngine.Read<Dictionary<string,object>>(MarkerPath(state))["Pid"])==pid&&Alive(pid),"Start did not adopt the running serve");
   Unmarked(state);o.Operation="update";Apply(o);
   Unmarked(InstallerEngine.State(o.InstallDir));
   Apply(new SetupOptions{Operation="uninstall",InstallDir=o.InstallDir});
   Assert(InstallerEngine.State(o.InstallDir)==null,"uninstall left the installation behind");
  });
  Case("unmarked-previous-version-serve-does-not-block-update",o=>{
   o.Port=FreePort();o.Start=true;Apply(o);var old=InstallerEngine.State(o.InstallDir);int pid=Unmarked(old);
   o.PackageDir=VersionedPackage("unmarked-next-package","0.1.5-review-unmarked",null);o.Operation="update";Apply(o);
   var next=InstallerEngine.State(o.InstallDir);int now=ServePid(next);
   Assert(!InstallerEngine.Same(old.CurrentExe,next.CurrentExe),"the fixture did not change the Bridge executable path");
   Assert(!Alive(pid),"the previous version's unmarked serve survived the update");
   using(var p=Process.GetProcessById(now))Assert(String.Equals(p.MainModule.FileName,next.CurrentExe,StringComparison.OrdinalIgnoreCase),"the new Bridge is not the one serving");
  });
  // An older version's Bridge of this installation, marked and running, is replaced by Start rather than
  // reused or left to make every later Start fail.
  Case("a-marked-older-version-serve-is-replaced-on-start",o=>{
   o.Port=FreePort();o.Start=true;Apply(o);var state=InstallerEngine.State(o.InstallDir);int oldPid=ServePid(state);string oldExe=state.CurrentExe;
   Assert(oldPid>0&&File.Exists(MarkerPath(state)),"the fixture did not start a marked Bridge");
   string nextDir=Path.Combine(o.InstallDir,"app","9.9.9-review-next");Directory.CreateDirectory(nextDir);string nextExe=Path.Combine(nextDir,"browser-bridge.exe");File.Copy(oldExe,nextExe);
   state.CurrentExe=nextExe;state.OwnedFiles=state.OwnedFiles.Concat(new[]{new OwnedFile{Path="app/9.9.9-review-next/browser-bridge.exe",Sha256=NativeIO.FileHash(nextExe)}}).ToArray();
   NativeIO.WriteText(Path.Combine(o.InstallDir,InstallerEngine.StateName),NativeIO.Json.Serialize(state));
   for(int attempt=0;attempt<2;attempt++)BridgeControl.Start(state);
   int now=ServePid(state);
   Assert(!Alive(oldPid),"the older version's Bridge was left running");
   using(var p=Process.GetProcessById(now))Assert(String.Equals(p.MainModule.FileName,nextExe,StringComparison.OrdinalIgnoreCase),"the current Bridge is not the one serving");
  });
  Case("foreign-serve-pid-is-never-adopted",o=>{
   Apply(o);var state=InstallerEngine.State(o.InstallDir);
   File.WriteAllText(Path.Combine(state.DataDir,"serve.pid"),Process.GetCurrentProcess().Id.ToString());
   Assert(BridgeControl.AdoptRunning(state)==null,"a process that is not this installation's Bridge was adopted");
   Assert(!File.Exists(MarkerPath(state)),"a marker was written for a foreign process");
   Assert(!BridgeControl.Stop(state),"Stop claimed to stop a foreign process");
  });
  // This installation's own executable serving another data folder passes every check but the token one:
  // only a serve that accepts this data folder's token is adopted.
  Case("own-executable-serving-another-data-folder-is-never-adopted",o=>{
   o.Port=FreePort();Apply(o);var state=InstallerEngine.State(o.InstallDir);string otherHome=Path.Combine(root,"other-home-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(otherHome);
   var info=new ProcessStartInfo(state.CurrentExe,"serve --port "+state.Port){UseShellExecute=false,CreateNoWindow=true};info.EnvironmentVariables["AGENT_BROWSER_HOME"]=otherHome;
   using(var foreign=Process.Start(info)){
    try{
     for(int i=0;i<50&&!File.Exists(Path.Combine(otherHome,"serve.pid"));i++)Thread.Sleep(100);Thread.Sleep(300);
     Assert(!foreign.HasExited,"the fixture serve did not start");
     File.WriteAllText(Path.Combine(state.DataDir,"serve.pid"),foreign.Id.ToString());
     Assert(BridgeControl.AdoptRunning(state)==null,"a serve of another data folder was adopted");
     Assert(!BridgeControl.Stop(state)&&!foreign.HasExited,"a serve of another data folder was stopped");
     Assert(!File.Exists(MarkerPath(state)),"a marker was written for a serve of another data folder");
    }finally{if(!foreign.HasExited){foreign.Kill();foreign.WaitForExit(5000);}File.Delete(Path.Combine(state.DataDir,"serve.pid"));}
   }
  });
  Case("serve-of-another-data-folder-is-never-adopted",o=>{
   o.Port=FreePort();o.Start=true;Apply(o);var first=InstallerEngine.State(o.InstallDir);int pid=ServePid(first);
   var other=new SetupOptions{PackageDir=package,InstallDir=o.InstallDir+"-other",Startup=false,Start=false,Port=o.Port};
   try{InstallerEngine.PrivateDirectory(other.InstallDir);Apply(other);var second=InstallerEngine.State(other.InstallDir);
    File.WriteAllText(Path.Combine(second.DataDir,"serve.pid"),pid.ToString());
    Assert(BridgeControl.AdoptRunning(second)==null,"another installation's serve was adopted");
    Assert(!BridgeControl.Stop(second)&&Alive(pid),"another installation's serve was stopped");
   }finally{if(InstallerEngine.State(other.InstallDir)!=null){File.Delete(Path.Combine(InstallerEngine.State(other.InstallDir).DataDir,"serve.pid"));Apply(new SetupOptions{Operation="uninstall",InstallDir=other.InstallDir});}}
  });
  Case("old-maintenance-copies-are-pruned",o=>{
   string cache=Path.Combine(o.InstallDir,"setup-cache"),keep=new string('a',64),old1=new string('b',64),busy=new string('c',64);
   foreach(string name in new[]{keep,old1,busy,"not-a-hash"}){Directory.CreateDirectory(Path.Combine(cache,name));File.WriteAllText(Path.Combine(cache,name,"AgentBrowser-Setup.exe"),name);}
   using(var held=new FileStream(Path.Combine(cache,busy,"AgentBrowser-Setup.exe"),FileMode.Open,FileAccess.Read,FileShare.None)){
    Program.PruneMaintenanceCache(cache,keep);
    Assert(Directory.Exists(Path.Combine(cache,keep)),"the current maintenance copy was removed");
    Assert(!Directory.Exists(Path.Combine(cache,old1)),"an old maintenance copy was kept");
    Assert(File.Exists(Path.Combine(cache,busy,"AgentBrowser-Setup.exe")),"a copy that is in use was removed");
    Assert(Directory.Exists(Path.Combine(cache,"not-a-hash")),"a folder that is not a maintenance copy was removed");
   }
   Program.PruneMaintenanceCache(Path.Combine(cache,"missing"),keep);
  });

  UpdateRuntimeCases();
  RunReleaseBoundaries(destination,source);
  Console.WriteLine("REVIEW "+count+" PASS, "+failures+" FAIL");if(failures>0)throw new Exception("Installer review regressions failed");return count;
 }
}
}
