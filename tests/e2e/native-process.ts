import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

type Profile = {
  home: string;
  profileId: string;
  distribution: string;
  executable: string;
  wsl: boolean;
  work: string;
};

// Test-only samples of the harness process, excluding Chrome, Bridge, MCP
// proxies and model fixtures. No command line or environment is logged.
const windows = String.raw`
$ErrorActionPreference="Stop"
$exe=$env:FIXTURE_EXE
$owned=Join-Path $env:FIXTURE_HOME "agents"
$id=$env:FIXTURE_PID
$crash=$env:FIXTURE_CRASH -eq "yes"
$hits=@()
if($id) {
  if($crash){throw "This path is for sampling only"}
  $p=[Diagnostics.Process]::GetProcessById([int]$id)
  if($p.MainModule.FileName -eq $exe) {$hits+=@($p)}
} else {
  $leaf=[IO.Path]::GetFileName($exe)
  if($leaf -notmatch "^(pi|omp)\.exe$"){throw "Use standalone Pi or OMP for the process test."}
  foreach($row in Get-CimInstance -Class Win32_Process -Filter ("Name = '"+$leaf+"'")) {
    if($row.ExecutablePath -ne $exe -or -not $row.CommandLine.Contains($owned)){continue}
    $p=[Diagnostics.Process]::GetProcessById($row.ProcessId)
    $null=$p.Handle
    if($p.MainModule.FileName -eq $exe -and [Math]::Abs(($p.StartTime - $row.CreationDate).TotalSeconds) -lt 0.1){$hits+=@($p)}
  }
}
if($hits.Count -ne 1){throw "Expected exactly one active worker in the test home."}
[long]$hits[0].WorkingSet64
if($crash){$hits[0].Kill();$null=$hits[0].WaitForExit(5000)}
`;
const linux = String.raw`
import { readFileSync, readdirSync, realpathSync } from "node:fs";
const [work,exe,crash]=process.argv.slice(1);
const here=realpathSync(work), image=realpathSync(exe);
const owned=pid=>{
  try{return realpathSync("/proc/"+pid+"/cwd")===here && realpathSync("/proc/"+pid+"/exe")===image;}catch{return false;}
};
const workers=readdirSync("/proc").filter(p=>/^\d+$/.test(p)&&owned(p));
if(workers.length!==1)throw Error("Expected exactly one worker in the isolated test directory");
const pid=workers[0];
console.log(Number(readFileSync("/proc/"+pid+"/status","utf8").match(/VmRSS:\s*(\d+) kB/)[1])*1024);
if(crash==="yes" && owned(pid))process.kill(Number(pid),"SIGKILL");
`;
export async function workerRss(h: Profile, crash = false) {
  if (
    !/^AgentBrowser-dev-e2e-[\w-]+$/.test(basename(dirname(h.home))) ||
    basename(h.home) !== "home" ||
    (crash && !/^(pi|omp)-(win|wsl)$/.test(h.profileId))
  ) {
    throw Error("Expected a disposable Playwright harness");
  }
  const system = join(process.env.SystemRoot!, "System32");
  const run = promisify(execFile);
  const terminate = crash ? "yes" : "no";
  const opts = { windowsHide: true, timeout: 15000 };
  if (h.wsl) {
    const { stdout } = await run(
      join(system, "wsl.exe"),
      [
        "--distribution",
        h.distribution,
        "--exec",
        "/usr/bin/node",
        "--input-type=module",
        "-e",
        linux,
        h.work,
        h.executable,
        terminate,
      ],
      opts,
    );
    return Number(stdout.trim());
  }
  const record =
    h.profileId === "opencode-win"
      ? JSON.parse(await readFile(join(h.home, "runtime.json"), "utf8")).runtimes[h.profileId]
      : undefined;
  const { stdout } = await run(
    join(system, "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", windows],
    {
      ...opts,
      env: {
        ...process.env,
        FIXTURE_HOME: h.home,
        FIXTURE_EXE: h.executable,
        FIXTURE_PID: String(record?.server?.pid ?? record?.launcher?.pid ?? ""),
        FIXTURE_CRASH: terminate,
      },
    },
  );
  return Number(stdout.trim());
}
