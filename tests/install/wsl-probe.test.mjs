import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const source = readFileSync(new URL("../../installer/Discovery.cs", import.meta.url), "utf8");
const match = /internal const string WslProbe=@"((?:[^"]|"")*)";/.exec(source);

// The temp HOME is interpolated into a RegExp; its path may contain metacharacters.
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("the WSL probe finds OpenCode installed through nvm or bun without a login PATH", () => {
  assert.ok(match, "WslProbe must be a verbatim constant so it can be tested");
  const probe = match[1].replaceAll('""', '"').replaceAll("\r\n", "\n");
  // The prefix carries metacharacters on purpose, so an unescaped pattern fails here.
  const home = mkdtempSync(join(tmpdir(), "ab-probe+(1)-"));
  const literalHome = escapeRegExp(home);
  try {
    for (const dir of [".nvm/versions/node/v22.0.0/bin", ".bun/bin"]) {
      mkdirSync(join(home, dir), { recursive: true });
      const exe = join(home, dir, "opencode"); writeFileSync(exe, "#!/bin/sh\necho opencode v2.6.7\n"); chmodSync(exe, 0o755);
    }
    const output = execFileSync("/bin/sh", ["-c", probe], { env: { HOME: home, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
    assert.match(output, new RegExp(`EXE\\t${literalHome}/\\.nvm/versions/node/v22\\.0\\.0/bin/opencode`));
    assert.match(output, new RegExp(`EXE\\t${literalHome}/\\.bun/bin/opencode`));
    assert.match(output, /^USER\t/m);
  } finally {
    // The fake HOME holds executable opencode stubs; never leave it behind in the shared temp folder.
    rmSync(home, { recursive: true, force: true });
  }
});

test("WSL discovery reports Pi and OMP as separate executable kinds without starting either", () => {
  const home=mkdtempSync(join(tmpdir(),"ab-native-"));
  try{
    const folder=join(home,".local","bin");
    mkdirSync(folder,{recursive:true});
    for(const name of ["pi","omp"]){
      const bin=join(folder,name);
      writeFileSync(bin,"#!/bin/sh\nexit 42\n");
      chmodSync(bin,0o700);
    }
    const result=execFileSync("/bin/sh",["-c",match[1].replaceAll('""','"').replaceAll("\r\n","\n")],{env:{HOME:home,PATH:"/usr/bin:/bin"},encoding:"utf8"});
    for(const name of ["pi","omp"])assert.ok(result.split("\n").includes(name.toUpperCase()+"\t"+join(folder,name)));
  }finally{rmSync(home,{recursive:true,force:true});}
});
