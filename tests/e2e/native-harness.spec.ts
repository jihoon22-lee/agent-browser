import { test, expect } from "@playwright/test";
import { startWorld, type World } from "./harness";
import { openModel } from "./panel-controls";
import { diagnose, setupHarness, startTurn, type Harness } from "./native-harness";
import { getTask, TASK_IDS } from "../agent/tasks/index.mjs";
import { Solver, solutions } from "./task-solvers";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { workerRss } from "./native-process";

const harnesses = (process.env.AB_HARNESSES ?? "pi,omp,opencode").split(",");
const stdioHarnesses = harnesses.filter((name) => name !== "opencode");
const platforms = (process.env.AB_PLATFORMS ?? "windows,wsl").split(",");
if (
  harnesses.some((name) => !["pi", "omp", "opencode"].includes(name)) ||
  platforms.some((os) => !["windows", "wsl"].includes(os))
) {
  throw Error("Specify pi, omp or opencode on windows or wsl");
}

/** Hold a real CLI's synthetic reply while the real Options page saves a name. */
async function renameInFlight(world: World, h: Harness) {
  const active = () => h.panel.evaluate(async profileId => {
    const { panelBrowserRequest } = await (globalThis as any).chrome.storage.local.get("panelBrowserRequest");
    return [panelBrowserRequest ?? []].flat()
      .filter(lease => lease.profileId === profileId)
      .map(({ sessionId, requestId }) => ({ sessionId, requestId }));
  }, h.profileId);
  const instance = async () => {
    // OpenCode's launch identity stays in this disposable test home's runtime
    // record. Only the stdio clients receive their instance in runtime.status.
    if (h.info.apiVersion === "v2") {
      return JSON.parse(await readFile(join(h.home, "runtime.json"), "utf8")).runtimes[h.profileId].instance;
    }
    return (await world.admin("runtime.status", { profileId: h.profileId })).instance;
  };
  const before = await active(), original = await instance();
  expect(before).toEqual([{ sessionId: expect.any(String), requestId: expect.any(String) }]);
  expect(original).toEqual(expect.any(String));
  const name = "실행 중 " + h.profileId;
  await world.adminPage.reload();
  await world.adminPage.getByRole("button", { name: "편집", exact: true }).click();
  await world.adminPage.getByLabel("이름", { exact: true }).fill(name);
  await world.adminPage.getByRole("button", { name: "프로필 저장", exact: true }).click();
  await expect(h.panel.locator(".workspace-identity .control-chip > strong")).toHaveText(name);
  expect(await instance()).toBe(original);
  expect(await active()).toEqual(before);
}

for (const name of harnesses) {
  for (const os of platforms) {
    test(name + " on " + os + " uses the panel's Chrome tab", async () => {
      expect(process.platform).toBe("win32");
      const world = await startWorld();
      let h: Harness | undefined;
      try {
        h = await setupHarness(world, name, os === "wsl");
        const page = await world.open("quality.html");
        const id = await world.tabId(page);
        const turn = await startTurn(h, page, "Read the page.");
        if (name !== "opencode") {
          await expect(h.panel.getByRole("textbox", { name: "메시지", exact: true })).not.toHaveAttribute(
            "placeholder",
            /커맨드/,
          );
          await expect(h.panel.getByRole("combobox", { name: "에이전트", exact: true })).toHaveCount(0);
          if (name === "omp") {
            await openModel(h.panel);
            await expect(h.panel.getByRole("combobox", { name: "OMP 모드" })).toHaveCount(1);
            await expect(h.panel.locator(".composer-capability")).toContainText("좌표 조작 미지원");
            await h.panel.keyboard.press("Escape");
          }
        }
        const attached = await turn.call("browser_tabs", { action: "attach" });
        expect(attached.ok, JSON.stringify(attached.error)).toBeTruthy();
        await renameInFlight(world, h);
        const snap = await turn.call("browser_snapshot", { operationId: attached.operationId });
        expect(snap.ok, JSON.stringify(snap.error)).toBeTruthy();
        expect(snap.data.tabId).toBe(id);
        const field = snap.data.frames.flatMap((f: any) => f.elements).find((e: any) => e.name === "Name");
        const fill = await turn.call("browser_fill", {
          operationId: attached.operationId,
          ref: field.ref,
          text: "실제 하네스",
        });
        expect(fill.ok, JSON.stringify(fill.error)).toBeTruthy();
        await expect(page.locator("#name")).toHaveValue("실제 하네스");
        await turn.finish("브라우저 입력 확인 완료");
      } catch (e) {
        await diagnose(h);
        throw e;
      } finally {
        await h?.close();
        await world.stop();
      }
    });
  }
}

// Use the exact solvers and goal checks used for MCP-only conformance.
// Tool arguments depend on the previous replies received by the real harness.
if (process.env.AB_SEEDS) {
  for (const name of harnesses) {
    for (const os of platforms) {
      test(name + " " + os + " panel task goals", async () => {
        expect(process.platform).toBe("win32");
        const world = await startWorld();
        let h: Harness | undefined;
        const scores = [];
        try {
          h = await setupHarness(world, name, os === "wsl");
          for (const seed of process.env.AB_SEEDS!.split(",").map(Number)) {
            for (const id of process.env.AB_CASES?.split(",") ?? TASK_IDS) {
              const task = getTask(id),
                params = task.params(seed);
              console.log("NATIVE_CASE", name, os, id, seed);
              await fetch(world.fixture.base + "/__reset?seed=" + seed, { method: "POST" });
              const before = new Set(world.context.pages());
              const page = await world.open(task.startPage);
              const tabId = await world.tabId(page);
              const turn = await startTurn(
                h,
                page,
                task.prompt({ fixtureUrl: world.fixture.base, tabId, params }),
              );
              const solver = new Solver(world, turn.call);
              await solver.attach(tabId);
              const text = await solutions[id].solve(solver, params);
              await solver.release();
              await turn.finish(text);
              const result = task.score({
                fixtureLog: await world.log(),
                finalText: text,
                initialTabId: tabId,
                fixtureUrl: world.fixture.base,
                params,
                finalTabs: await world.mcp.call("browser_tabs", { action: "list" }),
              });
              expect(Object.values(result.checks).every(Boolean), JSON.stringify(result.checks)).toBe(true);
              const firstVisibleMs = await turn.visible;
              expect(firstVisibleMs).not.toBeNull();
              const steps = turn.roundTrips.length + 1;
              expect(solver.count).toBe(steps - 1);
              const score = {
                name,
                os,
                id,
                seed,
                calls: solver.count,
                steps,
                firstVisibleMs,
                firstMs: Math.round(turn.firstMs),
                injectedInput: steps * h.usage.prompt_tokens,
                injectedOutput: steps * h.usage.completion_tokens,
                trips: turn.roundTrips.map(Math.round),
                checks: result.checks,
              };
              if (name !== "opencode") {
                const sessionId = await h.panel.evaluate(
                  async (p) => (await (globalThis as any).chrome.storage.local.get(p))[p],
                  "recentSession:" + h.profileId,
                );
                const scope = { profileId: h.profileId, instance: h.info.instance };
                await expect
                  .poll(async () => (await world.admin("agent.state", scope)).sessions[sessionId]?.type)
                  .toBe("idle");
                await world.admin("agent.remove", { ...scope, sessionId });
                // Wait for the open panel to observe the removal made by the
                // other client. A stale selection must not block the next task.
                const key = "recentSession:" + h.profileId;
                const panel = h.panel;
                await expect
                  .poll(() =>
                    panel.evaluate(
                      async (key) => (await (globalThis as any).chrome.storage.local.get(key))[key],
                      key,
                    ),
                  )
                  .toBe("");
              }
              for (const p of world.context.pages()) if (!before.has(p)) await p.close();
              scores.push(score);
              console.log("NATIVE_GOAL " + JSON.stringify(score));
            }
          }
          expect(scores.length).toBe(
            process.env.AB_SEEDS!.split(",").length * (process.env.AB_CASES?.split(",") ?? TASK_IDS).length,
          );
        } catch (e) {
          await diagnose(h);
          throw e;
        } finally {
          await h?.close();
          await world.stop();
        }
      });
    }
  }
}

for (const name of stdioHarnesses) {
  for (const os of platforms) {
    test(name + " " + os + " browser decisions and history", async () => {
      const world = await startWorld();
      let h: Harness | undefined;
      try {
        h = await setupHarness(world, name, os === "wsl");
        const { panel, profileId, info } = h;
        const scope = { profileId, instance: info.instance };
        const site = await world.open("quality.html");
        await world.adminPage.evaluate(() =>
          (globalThis as any).chrome.storage.local.set({
            confirmHighRisk: true,
            trustedInput: true,
            advancedBrowser: true,
          }),
        );
        await site.evaluate(() => {
          document.body.innerHTML =
            '<button type="button" onclick="document.body.dataset.hits=String(1+Number(document.body.dataset.hits||0))">Delete draft</button>';
        });
        const turn = await startTurn(h, site, "Check before deletion.");
        const { operationId } = await turn.call("browser_tabs", { action: "attach" });
        expect(operationId).toBeTruthy();
        const sessions = await world.admin("agent.sessions", scope);
        expect(sessions.length).toBe(1);
        const sessionId = sessions[0].id;
        const card = panel.getByRole("article", { name: "브라우저 작업 확인" });
        const count = async () => Number((await site.getAttribute("body", "data-hits")) ?? "0");
        for (const decision of ["no", "yes", "stale"]) {
          const result = turn.call("browser_click", {
            operationId,
            find: "Delete draft",
            waitFor: { element: "Delete draft" },
          });
          result.catch(() => {});
          await expect(card).toBeVisible({ timeout: 8000 });
          await expect(card).toContainText("Delete draft");
          if (decision === "no" && process.env.AB_GUI_CAPTURE)
            await panel.screenshot({ path: join(process.env.AB_GUI_CAPTURE, name + "-" + os + "-approval.png") });
          const pending = await world.admin("agent.state", scope);
          const questionId = pending.questions[0].id;
          expect(pending.questions[0].sessionID).toBe(sessionId);
          if (decision === "stale")
            await site.locator("button").evaluate((el) => el.replaceWith(el.cloneNode(true)));
          await card.getByRole("button", { name: decision === "no" ? "거부" : "진행 허용" }).click();
          await expect(card).toHaveCount(0);
          const r = await result;
          expect(r.ok, JSON.stringify(r.error)).toBe(decision === "yes");
          await expect(
            world.admin("agent.reply", { ...scope, sessionId, questionId, answer: { confirm: true } }),
          ).rejects.toThrow();
          expect(await count()).toBe(decision === "no" ? 0 : 1);
        }
        await turn.finish("승인 결과를 확인했습니다");
        await panel.close();
        await world.admin("agent.rename", { ...scope, sessionId, title: "검증 대화" });
        await world.admin("runtime.stop", { profileId });
        await expect(world.admin("agent.sessions", scope)).rejects.toThrow();
        const fresh = await world.admin("runtime.ensure", { profileId });
        expect(fresh.state, fresh.error).toBe("ready");
        const next = { profileId, instance: fresh.instance, sessionId };
        expect((await world.admin("agent.sessions", next)).map((s: any) => s.title)).toEqual(["검증 대화"]);
        const history = await world.admin("agent.messages", next);
        expect(history[0].parts[0].text).toContain("Check before deletion.");
        expect(history[0].parts[0].text).not.toContain("<agentbrowser");
        expect(history[1].parts.filter((p: any) => p.type === "tool" && p.tool === "browser_click")).toHaveLength(
          3,
        );
        expect(history[1].parts.at(-1).text).toContain("승인 결과를 확인했습니다");
        expect(await count()).toBe(1);
        await world.admin("agent.remove", next);
        expect(await world.admin("agent.sessions", next)).toEqual([]);
      } catch (e) {
        await diagnose(h);
        throw e;
      } finally {
        await h?.close();
        await world.stop();
      }
    });
  }
}

for (const name of stdioHarnesses) {
  for (const os of platforms) {
    test(name + " " + os + " stops outstanding confirmation and rejects late approvals", async () => {
      const world = await startWorld();
      let h: Harness | undefined;
      try {
        h = await setupHarness(world, name, os === "wsl");
        const { panel, profileId, info } = h;
        const scope = { profileId, instance: info.instance };
        const page = await world.open("quality.html");
        await world.adminPage.evaluate(() =>
          (globalThis as any).chrome.storage.local.set({ confirmHighRisk: true }),
        );
        await page.evaluate(() => {
          document.body.innerHTML = "<button onclick=\"this.textContent='removed'\">Delete draft</button>";
        });
        const turn = await startTurn(h, page, "Wait for the owner.");
        const { operationId } = await turn.call("browser_tabs", { action: "attach" });
        expect(operationId).toBeTruthy();
        const sessionId = (await world.admin("agent.sessions", scope))[0].id;
        // Hold the model inside this tool call. Cancellation must reach the CLI
        // even after the side panel that submitted the message closes.
        void turn.call("browser_click", { operationId, find: "Delete draft" }).catch(() => {});
        const card = panel.getByRole("article", { name: "브라우저 작업 확인" });
        await expect(card).toBeVisible({ timeout: 10000 });
        const questionId = (await world.admin("agent.state", scope)).questions[0].id;
        await panel.close();
        expect((await world.admin("operation.abort", { operationId })).aborted).toBe(true);
        await expect
          .poll(
            async () => {
              const state = await world.admin("agent.state", scope);
              return [state.questions.length, state.sessions[sessionId]?.type];
            },
            { timeout: 12000 },
          )
          .toEqual([0, "idle"]);
        await expect(
          world.admin("agent.reply", { ...scope, sessionId, questionId, answer: { confirm: true } }),
        ).rejects.toThrow();
        await expect(page.getByRole("button")).toHaveText("Delete draft");
        const messages = await world.admin("agent.messages", { ...scope, sessionId });
        expect(messages.at(-1).info.error).toBeTruthy();
      } finally {
        await h?.close();
        await world.stop();
      }
    });
  }
}

// One OMP process with two conversations plus Pi and OpenCode. Keep model
// requests open so these really contend for the same Chrome instance.
if (["opencode", "pi", "omp"].every((n) => harnesses.includes(n))) {
  for (const os of platforms) {
    test("mixed harnesses enforce ownership across four conversations on " + os, async () => {
      const world = await startWorld();
      const active: Harness[] = [];
      try {
        const open = async (name: string) => {
          const h = await setupHarness(world, name, os === "wsl");
          active.push(h);
          return h;
        };
        const start = async (h: Harness, tag: string) => {
          const page = await world.open("quality.html?turn=" + tag);
          const turn = await startTurn(h, page, "Work only in " + tag);
          const tabId = await world.tabId(page);
          const attached = await turn.call("browser_tabs", { action: "attach", tabId });
          expect(attached.ok, JSON.stringify(attached.error)).toBeTruthy();
          const operationId = attached.operationId!;
          const sessionId = await h.panel.evaluate(
            async (p) => (await (globalThis as any).chrome.storage.local.get(p))[p],
            "recentSession:" + h.profileId,
          );
          return { h, page, turn, tabId, operationId, sessionId };
        };
        const pi = await start(await open("pi"), "first");
        const omp = await open("omp");
        const a = await start(omp, "second");
        const b = await start(omp, "third");
        const oc = await start(await open("opencode"), "fourth");
        const all = [pi, a, b, oc];
        expect(new Set(all.map((item) => item.operationId)).size).toBe(4);
        await oc.h.panel.getByRole("tab", { name: "세션", exact: true }).click();
        const activeRows = oc.h.panel.getByRole("region", { name: "진행 중인 대화" });
        await expect(activeRows.getByRole("button", { name: /열기$/ })).toHaveCount(4);
        if (process.env.AB_GUI_CAPTURE)
          await oc.h.panel.screenshot({ path: join(process.env.AB_GUI_CAPTURE, "sessions-" + os + ".png") });
        await activeRows.getByRole("button", { name: /pi-.*열기$/ }).click();
        await expect(oc.h.panel.getByRole("button", { name: "실행 설정" })).toContainText(pi.h.profileId);
        await oc.h.panel.getByRole("tab", { name: "세션", exact: true }).click();
        await activeRows.getByRole("button", { name: /opencode-.*열기$/ }).click();
        await expect(oc.h.panel.getByRole("button", { name: "실행 설정" })).toContainText(oc.h.profileId);
        const storage = async () =>
          world.adminPage.evaluate(() =>
            (globalThis as any).chrome.storage.local.get(["clientId", "panelBrowserRequest"]),
          );
        const { clientId, panelBrowserRequest } = await storage();
        expect(panelBrowserRequest.length).toBe(4);
        const fifth = await world.adminPage.evaluate(
          (lease) =>
            (globalThis as any).chrome.runtime.sendMessage({
              kind: "request-prepare",
              target: null,
              lease: { ...lease, requestId: crypto.randomUUID(), sessionId: "ses_fifth", messageId: "msg_fifth" },
            }),
          panelBrowserRequest[0],
        );
        expect(fifth.ok).toBe(false);
        expect((await storage()).panelBrowserRequest.length).toBe(4);
        expect((await world.mcp.call("browser_tabs", { action: "release", operationId: pi.operationId })).ok).toBe(
          false,
        );
        expect(
          (await b.turn.call("browser_fill", { operationId: a.operationId, find: "Name", text: "wrong" })).ok,
        ).toBe(false);
        expect((await pi.turn.call("browser_tabs", { action: "attach", tabId: a.tabId })).ok).toBe(false);
        await expect(a.page.locator("#name")).toHaveValue("");
        const owned = { operationId: a.operationId, clientId };
        await world.admin("operation.pause", owned);
        const pending = a.turn.call("browser_snapshot", { operationId: a.operationId });
        expect(
          await Promise.race([
            pending.then(() => true),
            new Promise((resolve) => setTimeout(() => resolve(false), 500)),
          ]),
        ).toBe(false);
        await world.admin("operation.resume", owned);
        expect((await pending).error?.code).toBe("STALE_ELEMENT");
        await world.restartWorker();
        for (const item of all) {
          const snapshot = await item.turn.call("browser_snapshot", { operationId: item.operationId });
          expect(snapshot.data?.tabId, JSON.stringify(snapshot.error)).toBe(item.tabId);
          const ref = snapshot.data.frames.flatMap((f: any) => f.elements).find((e: any) => e.name === "Name").ref;
          const write = await item.turn.call("browser_fill", {
            operationId: item.operationId,
            ref,
            text: "only " + item.tabId,
          });
          expect(write.ok, JSON.stringify(write.error)).toBe(true);
          await expect(item.page.locator("#name")).toHaveValue("only " + item.tabId);
        }
        await world.admin("operation.abort", { operationId: b.operationId });
        const states = async (h: Harness) =>
          (await world.admin("agent.state", { profileId: h.profileId, instance: h.info.instance })).sessions;
        await expect.poll(async () => (await states(omp))[b.sessionId]?.type).toBe("idle");
        expect((await states(omp))[a.sessionId].type).toBe("busy");
        expect((await states(pi.h))[pi.sessionId].type).toBe("busy");
        expect((await a.turn.call("browser_snapshot", { operationId: a.operationId })).ok).toBe(true);
        // Restarting the extension worker must not move all mounted panels
        // to the last profile selected in the OpenCode panel.
        for (const h of active) {
          await expect(h.panel.getByRole("button", { name: "실행 설정" })).toContainText(h.profileId);
        }
        await oc.turn.finish("OpenCode done");
        await world.admin("operation.abort");
        for (const item of [pi, a]) {
          await expect.poll(async () => (await states(item.h))[item.sessionId]?.type).toBe("idle");
        }
        for (const item of all) await expect(item.page.locator("#name")).toHaveValue("only " + item.tabId);
      } finally {
        await Promise.allSettled(active.map((h) => h.close()));
        await world.stop();
      }
    });
  }
}

if (process.env.AB_TEST_DOWNLOADS === "1") {
  for (const name of harnesses) {
    for (const os of platforms) {
      test(name + " " + os + " controls files, native input, frames and capture", async () => {
        const world = await startWorld();
        let h: Harness | undefined;
        try {
          await world.adminPage.evaluate(() =>
            (globalThis as any).chrome.storage.local.set({ trustedInput: true, advancedBrowser: true }),
          );
          h = await setupHarness(world, name, os === "wsl");
          const page = await world.open("pointer.html");
          const png = Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
            "base64",
          );
          const turn = await startTurn(h, page, "Use the attached image on this fixture.", {
            name: "a.png",
            mimeType: "image/png",
            buffer: png,
          });
          if (name === "omp") expect(turn.tools.some((t) => t.endsWith("browser_pointer"))).toBe(false);
          const attached = await turn.call("browser_tabs", { action: "attach" });
          const operationId = attached.operationId;
          expect(operationId, JSON.stringify(attached.error)).toBeTruthy();
          const ok = async (tool: string, args: Record<string, unknown> = {}) => {
            const result = await turn.call("browser_" + tool, { operationId, ...args });
            expect(result.ok, tool + " " + JSON.stringify(result.error)).toBe(true);
            return result;
          };
          const ref = async (label: string, child = false) => {
            const snapshot = await ok("snapshot");
            const frame = snapshot.data.frames.find(
              (f: any) => (!child || f.frameId !== 0) && f.elements.some((e: any) => e.name === label),
            );
            expect(frame, "Could not find " + label).toBeTruthy();
            return frame.elements.find((e: any) => e.name === label).ref;
          };
          const other = await turn.call("browser_upload", {
            operationId,
            ref: await ref("사진 선택"),
            file: "other.png",
          });
          expect(other.ok).toBe(false);
          await expect(page.locator("#file-name")).toHaveText("파일 없음");
          await ok("upload", { ref: await ref("사진 선택"), file: "a.png" });
          await expect(page.locator("#file-name")).toHaveText("a.png image/png " + png.length);
          await ok("navigate", { url: world.fixture.base + "/frames.html" });
          await ok("click", { ref: await ref("프레임 버튼", true) });
          await expect(page.frameLocator("#same").locator("#child")).toHaveText("눌림");
          await ok("navigate", { url: world.fixture.base + "/advanced.html" });
          const typed = await ok("fill", { ref: await ref("Native text"), text: "신뢰 입력🙂" });
          expect(typed.verified?.trusted).toBe(true);
          await expect(page.locator("#text")).toHaveValue("신뢰 입력🙂");
          const shot = await ok("screenshot", {
            scope: "region",
            region: { x: 10, y: 20, width: 200, height: 100 },
          });
          expect(shot.data.geometry.imageWidth / shot.data.geometry.imageHeight).toBeCloseTo(2, 1);
          const pending = page.waitForEvent("download", { timeout: 10000 });
          pending.catch(() => {});
          await ok("click", { ref: await ref("Download report") });
          const download = await pending;
          expect(await readFile((await download.path())!, "utf8")).toBe("synthetic test only");
          const items = (await ok("downloads", { action: "list" })).data.downloads;
          expect(items).toHaveLength(1);
          expect(items[0].bound).toBe(false);
          const downloadId = items[0].id;
          expect((await turn.call("browser_downloads", { operationId, action: "status", downloadId })).ok).toBe(
            false,
          );
          const bound = await world.adminPage.evaluate(
            (args) => (globalThis as any).chrome.runtime.sendMessage({ kind: "download-bind", ...args }),
            { operationId, downloadId },
          );
          expect(bound.ok).toBe(true);
          expect((await ok("downloads", { action: "wait", downloadId, timeoutMs: 5000 })).data.complete).toBe(
            true,
          );
          const pdf = (await ok("downloads", { action: "savePdf" })).data;
          const path = await world.adminPage.evaluate(
            async (id) => (await (globalThis as any).chrome.downloads.search({ id }))[0]?.filename,
            pdf.id,
          );
          const bytes = await readFile(path);
          expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
          expect(bytes.length).toBe(pdf.size);
          await turn.finish("첨부와 PDF 처리 완료");
        } finally {
          await h?.close();
          await world.stop();
        }
      });
    }
  }
}

for (const name of stdioHarnesses) {
  for (const os of platforms) {
    test(name + " " + os + " routes native questions and permissions to the panel", async () => {
      const world = await startWorld();
      let h: Harness | undefined;
      try {
        h = await setupHarness(world, name, os === "wsl", { question: true });
        const page = await world.open("quality.html");
        const { panel, info, profileId } = h;
        const scope = { profileId, instance: info.instance };
        const turn = await startTurn(h, page, "Ask for a synthetic answer.");
        const form = panel.locator(".a2ui-form-card");
        const request =
          name === "pi"
            ? turn.invoke("fixture_question", {})
            : turn.invoke("ask", {
                html: '<form><label>시험 항목<input type="text" name="answer" required></label></form>',
              });
        request.catch(() => {});
        await Promise.race([
          expect(form).toBeVisible(),
          request.then((reply) => {
            throw Error("Missing form " + reply.unparsed);
          }),
        ]);
        const pending = (await world.admin("agent.state", scope)).questions[0];
        await expect(
          world.admin("agent.reply", {
            ...scope,
            questionId: pending.id,
            sessionId: "other",
            answer: { value: "not allowed" },
          }),
        ).rejects.toThrow();
        await form.getByRole("textbox").fill("합성답변한번");
        await form.getByRole("button", { name: "답변 제출" }).click();
        expect((await request).unparsed).toContain("합성답변한번");
        await expect(form).toHaveCount(0);
        if (name === "omp") {
          for (const allow of [false, true]) {
            const marker = allow ? "synthetic_ok" : "denied_fixture";
            const call = turn.invoke("bash", { command: "echo " + marker });
            call.catch(() => {});
            const card = panel.getByRole("article", { name: "권한 요청" });
            await Promise.race([
              expect(card).toBeVisible(),
              call.then((reply) => {
                throw Error("Missing permission " + reply.unparsed);
              }),
            ]);
            await expect(card).not.toContainText("이 규칙 기억");
            await expect(card).not.toContainText("OpenCode");
            await expect(card).toContainText(marker);
            await card.getByRole("button", { name: allow ? "한 번 허용" : "거부" }).click();
            const reply = await call;
            if (allow) expect(reply.unparsed).toContain(marker);
            else expect(reply.unparsed).toMatch(/denied|rejected|declined|cancelled/i);
          }
        }
        await turn.finish("답변과 권한 처리 완료");
      } finally {
        await h?.close();
        await world.stop();
      }
    });
  }
}

test("Options searches the selected Windows installation and explicit WSL distribution", async () => {
  const previous = process.env.PATH;
  const names = harnesses;

  if (platforms.includes("windows")) {
    process.env.PATH = [
      ...names.map((name) => dirname(process.env["AB_WIN_" + name.toUpperCase()]!)),
      previous,
    ].join(";");
  }
  const world = await startWorld().finally(() => {
    process.env.PATH = previous;
  });
  try {
    const options = await world.context.newPage();
    await options.goto("chrome-extension://" + world.extensionId + "/" + world.manifest.options_page);
    await options.setViewportSize({ width: 945, height: 1010 });
    for (const os of platforms) {
      await options.getByLabel("실행 방식", { exact: false }).first().selectOption(os);
      if (os === "wsl") await options.getByLabel("WSL 배포판").fill(process.env.AB_DISTRO ?? "Ubuntu");
      for (const name of names) {
        await options.getByRole("combobox", { name: "하네스", exact: true }).selectOption(name);
        const expected = process.env[(os === "wsl" ? "AB_WSL_" : "AB_WIN_") + name.toUpperCase()]!;
        const file = options.getByLabel(/실행 파일의 절대 경로/);
        await file.fill("manual");
        await options.getByRole("button", { name: /실행 파일 찾기/ }).click();
        const hit = options.getByRole("button", { name: expected, exact: true });
        await expect(hit).toBeVisible({ timeout: 45_000 });
        await expect(file).toHaveValue("manual");
        await hit.click();
        await expect(file).toHaveValue(expected);
      }
    }
    expect((await world.admin("profile.list")).profiles).toHaveLength(0);
    if (process.env.AB_GUI_CAPTURE) {
      await options.getByLabel(/실행 파일의 절대 경로/).fill("/home/user/.local/bin/omp");
      await options.screenshot({ path: join(process.env.AB_GUI_CAPTURE, "options.png"), fullPage: true });
    }
  } finally {
    await world.stop();
  }
});

for (const name of harnesses) {
  for (const os of platforms) {
    test(name + " " + os + " samples working set and recovers from worker loss", async () => {
      const world = await startWorld();
      let h: Harness | undefined;
      try {
        h = await setupHarness(world, name, os === "wsl");
        const page = await world.open("quality.html");
        const turn = await startTurn(h, page, "Operate once.");
        const attached = await turn.call("browser_tabs", { action: "attach" });
        expect(attached.ok).toBe(true);
        const op = attached.operationId;
        const snapshot = await turn.call("browser_snapshot", { operationId: op });
        const field = snapshot.data.frames.flatMap((f: any) => f.elements).find((e: any) => e.name === "Name");
        await page.evaluate(() =>
          document.querySelector("#name")?.addEventListener("change", () => {
            document.body.dataset.writes = String(Number(document.body.dataset.writes ?? 0) + 1);
          }),
        );
        expect((await turn.call("browser_fill", { operationId: op, ref: field.ref, text: "한 번" })).ok).toBe(
          true,
        );
        const rss = await workerRss(h);
        expect(rss).toBeGreaterThan(0);
        console.log("NATIVE_PROCESS " + JSON.stringify({ name, os, startupMs: h.startupMs, rss }));
        if (name === "opencode") {
          await turn.finish("한 번 완료");
          return;
        }
        const profileId = h.profileId;
        const before = { profileId, instance: h.info.instance };
        const sessionId = (await world.admin("agent.sessions", before))[0].id;
        await h.panel.close();
        await workerRss(h, true);
        await expect
          .poll(async () => {
            const state = await world.admin("agent.state", before).catch(() => null);
            return state?.sessions[sessionId]?.type;
          })
          .toBe("idle");
        await world.admin("runtime.stop", { profileId });
        const fresh = await world.admin("runtime.ensure", { profileId });
        expect(fresh.state, fresh.error).toBe("ready");
        const scope = { profileId, instance: fresh.instance, sessionId };
        const messages = await world.admin("agent.messages", scope);
        expect(
          messages.at(-1)?.info?.error,
          "a partially delivered turn must be identified as interrupted",
        ).toBeTruthy();
        await expect(page.locator("#name")).toHaveValue("한 번");
        await expect(page.locator("body")).toHaveAttribute("data-writes", "1");
        await expect(world.admin("agent.send", { ...before, sessionId })).rejects.toThrow();
      } finally {
        await h?.close();
        await world.stop();
      }
    });
  }
}

for (const name of stdioHarnesses) {
  for (const os of platforms) {
    test(name + " " + os + " verifies the chosen model, thinking, stream, and rejected selection", async () => {
      const world = await startWorld();
      let h: Harness | undefined;
      try {
        h = await setupHarness(world, name, os === "wsl", { selection: true });
        const { profileId, info, panel } = h;
        const scope = { profileId, instance: info.instance };
        const catalog = await world.admin("agent.catalog", scope);
        const model = catalog.models.find((m: any) => m.modelID === "second");
        expect(model).toBeTruthy();
        const variant = model.variants.includes("low") ? "low" : model.variants.at(-1);
        expect(variant).toBeTruthy();
        const mode = name === "omp" ? catalog.modes.find((m: string) => m !== catalog.mode) : undefined;
        if (name === "omp") expect(mode).toBeTruthy();
        const chosen = { providerID: "fixture", modelID: "second", variant };
        const created = await world.admin("agent.create", {
          ...scope,
          title: "다른 모델",
          model: chosen,
          agent: mode,
        });
        expect(created.model).toEqual(chosen);
        if (mode) expect(created.agent).toBe(mode);
        const sid = created.id;
        // Plan mode requires a plan tool and a separate approval. Change back
        // to the advertised default for this text-only streaming check.
        if (mode) {
          await world.admin("agent.select", { ...scope, sessionId: sid, agent: catalog.mode });
          expect((await world.admin("agent.sessions", scope))[0].agent).toBe(catalog.mode);
        }
        const lease = {
          profileId,
          directory: info.directory,
          requestId: crypto.randomUUID(),
          sessionId: sid,
          messageId: "msg_" + crypto.randomUUID(),
        };
        const page = await world.open("quality.html");
        const target = { tabId: await world.tabId(page), windowId: 1 };
        const prepared = await panel.evaluate(
          (args) => (globalThis as any).chrome.runtime.sendMessage({ kind: "request-prepare", ...args }),
          { lease, target },
        );
        expect(prepared.ok).toBe(true);
        const params = {
          ...scope,
          sessionId: sid,
          requestId: lease.requestId,
          messageID: lease.messageId,
          text: "AB-FIXTURE-" + crypto.randomUUID(),
          model: chosen,
          agent: catalog.mode,
        };
        await world.admin("agent.send", params);
        const completion = await h.next();
        expect(completion.model).toBe("second");
        await expect(world.admin("agent.send", params)).rejects.toThrow();
        h.send(completion.id, { split: "첫 부분", text: "과 끝" });
        const latest = async () => (await world.admin("agent.messages", { ...scope, sessionId: sid })).at(-1);
        await expect
          .poll(async () => (await latest()).parts.at(-1)?.text, { intervals: [50, 100, 200] })
          .toBe("첫 부분");
        expect((await world.admin("agent.state", scope)).sessions[sid].type).toBe("busy");
        await expect.poll(async () => (await latest()).parts.at(-1)?.text).toBe("첫 부분과 끝");
        await expect.poll(async () => (await world.admin("agent.state", scope)).sessions[sid].type).toBe("idle");
        await expect(world.admin("agent.send", params)).rejects.toThrow();
        const missing = { providerID: "fixture", modelID: "missing" };
        await expect(world.admin("agent.create", { ...scope, model: missing })).rejects.toThrow();
        expect((await world.admin("agent.sessions", scope)).map((s: any) => s.id)).toEqual([sid]);
        await expect(
          world.admin("agent.select", { ...scope, sessionId: sid, model: { ...chosen, variant: "missing" } }),
        ).rejects.toThrow();
        expect((await world.admin("agent.sessions", scope))[0].model).toEqual(chosen);
        if (name === "pi") {
          const settings = JSON.parse(await readFile(join(h.dir, "agent", "settings.json"), "utf8"));
          expect(settings.defaultModel).toBe("fixture");
        }
      } finally {
        await h?.close();
        await world.stop();
      }
    });
  }
}

// The only native protocol that names the model on the actual tool-call
// message is Pi. Never infer visual capability from a user-selected label.
if (harnesses.includes("pi")) {
  for (const os of platforms) {
    test("Pi " + os + " uses a verified visual call only once", async () => {
      const world = await startWorld();
      let h: Harness | undefined;
      try {
        await world.adminPage.evaluate(() =>
          (globalThis as any).chrome.storage.local.set({ trustedInput: true, advancedBrowser: true }),
        );
        h = await setupHarness(world, "pi", os === "wsl");
        const page = await world.open("advanced.html");
        const turn = await startTurn(h, page, "Inspect the fixture canvas.");
        const { operationId } = await turn.call("browser_tabs", { action: "attach" });
        const shot = await turn.invoke("browser_screenshot", { operationId });
        expect(shot.result?.ok).toBe(true);
        expect(shot.image, "PNG reached the model request").toBe(true);
        const { captureId, geometry } = shot.result!.data;
        expect(captureId).toBeTruthy();
        const box = (await page.locator("canvas").boundingBox())!;
        const args = {
          operationId,
          captureId,
          x: ((box.x + 30) * geometry.imageWidth) / geometry.width,
          y: ((box.y + 30) * geometry.imageHeight) / geometry.height,
        };
        const click = await turn.call("browser_pointer", args);
        expect(click.ok, JSON.stringify(click.error)).toBe(true);
        await expect(page.locator("#count")).toHaveText("1");
        const duplicate = await turn.call("browser_pointer", args);
        expect(duplicate.ok).toBe(false);
        await expect(page.locator("#count")).toHaveText("1");
        await turn.finish("한 번 클릭 완료");
      } finally {
        await h?.close();
        await world.stop();
      }
    });
  }
}

if (process.env.AB_TEST_IDLE === "1" && harnesses.includes("pi")) {
  for (const os of platforms) {
    test("Pi " + os + " reaps a real idle worker after fifteen minutes and reloads its history", async () => {
      const world = await startWorld();
      let h: Harness | undefined;
      try {
        h = await setupHarness(world, "pi", os === "wsl");
        const scope = { profileId: h.profileId, instance: h.info.instance };
        const page = await world.open("quality.html");
        const turn = await startTurn(h, page, "Read only.");
        expect((await turn.call("browser_snapshot", {})).ok).toBe(true);
        await turn.finish("대기 전 확인");
        const sessionId = (await world.admin("agent.sessions", scope))[0].id;
        await expect
          .poll(async () => (await world.admin("agent.state", scope)).sessions[sessionId]?.type)
          .toBe("idle");
        const at = performance.now();
        await expect
          .poll(
            async () => {
              const state = await world.admin("agent.state", scope);
              return !state.sessions[sessionId] && !state.mcp;
            },
            { timeout: 17 * 60_000, intervals: [30_000] },
          )
          .toBe(true);
        const seconds = Math.round((performance.now() - at) / 1000);
        expect(seconds).toBeGreaterThanOrEqual(895);
        const panel = h.panel;
        const key = "recentSession:" + h.profileId;
        expect(
          await panel.evaluate(async (key) => (await (globalThis as any).chrome.storage.local.get(key))[key], key),
        ).toBe(sessionId);
        await expect(panel.locator(".turn.assistant")).toContainText("대기 전 확인");
        const marker = "AB-FIXTURE-" + crypto.randomUUID();
        await panel.getByRole("textbox", { name: "메시지", exact: true }).fill(marker + " Continue.");
        await page.bringToFront();
        await panel
          .getByRole("button", { name: "보내기", exact: true })
          .evaluate((b: HTMLButtonElement) => b.click());
        const pending = await h.next();
        expect(pending.request).toBe(marker);
        h.send(pending.id, { text: "대기 후 확인" });
        await expect(panel.locator(".turn.assistant").last()).toContainText("대기 후 확인");
        const history = await world.admin("agent.messages", { ...scope, sessionId });
        expect(history).toHaveLength(4);
        expect(history[1].parts.at(-1).text).toContain("대기 전 확인");
        expect(history[1].info.error).toBeUndefined();
        expect(history[3].parts.at(-1).text).toContain("대기 후 확인");
        expect(history[3].info.error).toBeUndefined();
        expect((await world.admin("agent.state", scope)).mcp).toBe(true);
        expect(await workerRss(h)).toBeGreaterThan(0);
        console.log("NATIVE_IDLE " + JSON.stringify({ os, seconds }));
      } finally {
        await h?.close();
        await world.stop();
      }
    });
  }
}
