using System;
using System.Drawing;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Windows.Forms;

namespace AgentBrowser.Installer {
    internal static class SetupDisplayTests {
        static void Check(Control parent) {
            foreach (Control control in parent.Controls) {
                if (!control.Visible) continue;
                if (control is Label && control.Text.Length > 0) {
                    var size = TextRenderer.MeasureText(control.Text, control.Font, new Size(control.ClientSize.Width, Int32.MaxValue), TextFormatFlags.WordBreak);
                    if (size.Height > control.ClientSize.Height + 2)
                        throw new Exception("Clipped label: " + control.Text + " required=" + size.Height + " actual=" + control.Height);
                }
                Check(control);
            }
        }
        // A visible label or text box must lie inside its parent's client area and inside the window's: the part
        // outside is cut off. Inside a scrolling panel the content may run past the bottom (the panel scrolls),
        // but never past the right edge, unless the screen is too narrow for the window: then the panel shows a
        // horizontal scrollbar and the text is reached by scrolling.
        static readonly List<string> OutOfBounds = new List<string>();
        static bool ScrollsSideways(Control panel) {
            var scroll = panel as ScrollableControl; var form = panel.FindForm();
            return scroll != null && scroll.AutoScroll && scroll.HorizontalScroll.Visible && form != null && form.Width >= Screen.FromControl(form).WorkingArea.Width;
        }
        static void CheckBounds(Control root, string where) { CheckBounds(root, root, where, false, ScrollsSideways(root)); }
        static void CheckBounds(Control root, Control parent, string where, bool scrolled, bool sideways) {
            foreach (Control control in parent.Controls) {
                if (!control.Visible) continue;
                if ((control is Label || control is TextBoxBase) && control.Width > 2 && control.Height > 2) {
                    var inParent = control.Bounds; var client = parent.ClientRectangle;
                    var scroll = parent as ScrollableControl;
                    bool scrolls = scroll != null && scroll.AutoScroll;
                    if ((!ScrollsSideways(parent) && (inParent.Left < -1 || inParent.Right > client.Right + 1)) || (!scrolls && (inParent.Top < -1 || inParent.Bottom > client.Bottom + 1)))
                        OutOfBounds.Add(where + ": " + Describe(control) + " bounds=" + inParent + " outside parent " + Describe(parent) + " client=" + client);
                    var inRoot = root.RectangleToClient(control.Parent.RectangleToScreen(control.Bounds));
                    if ((!sideways && (inRoot.Left < -1 || inRoot.Right > root.ClientSize.Width + 1)) || (!scrolled && !scrolls && (inRoot.Top < -1 || inRoot.Bottom > root.ClientSize.Height + 1)))
                        OutOfBounds.Add(where + ": " + Describe(control) + " rect=" + inRoot + " outside the window client=" + root.ClientRectangle);
                }
                var own = control as ScrollableControl;
                CheckBounds(root, control, where, scrolled || (own != null && own.AutoScroll), sideways || ScrollsSideways(control));
            }
        }
        // Sibling controls must not cover each other: the one added first is on top and hides the other's text.
        static readonly List<string> Overlaps = new List<string>();
        static string Describe(Control c) { return (c.Name.Length > 0 ? c.Name : c.GetType().Name) + "[" + (c.Text.Length > 24 ? c.Text.Substring(0, 24) : c.Text) + "]"; }
        static void CheckOverlap(Control parent, string where) {
            // Thin docked separator lines are decoration, not content.
            var shown = parent.Controls.Cast<Control>().Where(c => c.Visible && c.Width > 2 && c.Height > 2).ToList();
            for (int i = 0; i < shown.Count; i++) for (int j = i + 1; j < shown.Count; j++) {
                var hit = Rectangle.Intersect(shown[i].Bounds, shown[j].Bounds);
                // 1 px of tolerance for rounding when the form scales with the font.
                if (hit.Width > 1 && hit.Height > 1) Overlaps.Add(where + ": " + Describe(shown[i]) + " covers " + Describe(shown[j]) + " by " + hit.Width + "x" + hit.Height);
            }
            foreach (var child in shown) CheckOverlap(child, where);
        }
        // A button sized from the point size alone clips its caption on a scaled display.
        static void CheckButton(Control parent, string name) {
            var found = parent.Controls.Find(name, true);
            if (found.Length != 1) throw new Exception("Button missing: " + name);
            var needed = TextRenderer.MeasureText(found[0].Text, found[0].Font);
            if (found[0].Height < needed.Height || found[0].Width < needed.Width)
                throw new Exception("Clipped button: " + name + " required=" + needed + " actual=" + found[0].Size);
        }
        // The step bar is one line: every step must fit inside it at any font size, and the current step always
        // shows its name. At the design size every step shows its name; a larger font or a narrower window
        // shortens only the other steps to their number or check.
        static void CheckStepBar(Form form, bool fullNames) {
            var found = form.Controls.Find("StepBar", true);
            if (found.Length != 1) throw new Exception("Step bar missing");
            foreach (Control step in found[0].Controls) {
                if (step.Right > found[0].ClientSize.Width || step.Bottom > found[0].ClientSize.Height)
                    throw new Exception("Clipped step: " + step.Text + " bounds=" + step.Bounds + " bar=" + found[0].ClientSize);
                if (step.Text == "›") continue;
                if ((step.Font.Bold || fullNames) && !step.Text.Contains(" ")) throw new Exception("Step without its name: " + step.Text + " bar=" + found[0].ClientSize);
            }
            if (found[0].Controls.Count == 0) throw new Exception("Step bar is empty");
        }
        [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
        // The picture must be the window as Windows composes it. DrawToBitmap paints child controls in
        // another order than the screen does, so a label covering a field does not show in it.
        [System.Runtime.InteropServices.DllImport("dwmapi.dll")] static extern int DwmFlush();
        // A window taller or wider than the screen is pictured as a user gets it: fitted to the screen, as the
        // window's Shown handler does. Windows does not draw the part of a window that lies outside the screen.
        static void CaptureAsShown(Form form, string path) {
            var area = Screen.FromControl(form).WorkingArea; var size = form.Size; var location = form.Location;
            form.Size = new Size(Math.Min(size.Width, area.Width), Math.Min(size.Height, area.Height)); form.Location = area.Location; Application.DoEvents();
            Capture(form, path);
            form.Size = size; form.Location = location; Application.DoEvents();
        }
        static void Capture(Form form, string path) {
            form.Refresh();Application.DoEvents();form.Update();
            // PrintWindow copies what the compositor last presented. Right after a resize that is still the
            // old picture, so let two frames pass.
            DwmFlush();DwmFlush();Application.DoEvents();
            using (var bitmap = new Bitmap(form.Width, form.Height)) {
                bool drawn;
                using (var graphics = Graphics.FromImage(bitmap)) { IntPtr dc = graphics.GetHdc(); try { drawn = PrintWindow(form.Handle, dc, 2); } finally { graphics.ReleaseHdc(dc); } }
                // Modal dialogs captured right after ShowDialog can return an uncomposited black surface with PW_RENDERFULLCONTENT(2); fall back to WM_PRINT(0).
                if (drawn && bitmap.Width > 80 && bitmap.Height > 80 && bitmap.GetPixel(bitmap.Width / 2, bitmap.Height / 2).ToArgb() == Color.Black.ToArgb()) {
                    using (var graphics = Graphics.FromImage(bitmap)) { IntPtr dc = graphics.GetHdc(); try { drawn = PrintWindow(form.Handle, dc, 0); } finally { graphics.ReleaseHdc(dc); } }
                }
                if (!drawn) { form.DrawToBitmap(bitmap, new Rectangle(Point.Empty, bitmap.Size)); Console.WriteLine("WARN capture fallback: " + path); }
                bitmap.Save(path);
            }
        }
        [STAThread] public static int Main(string[] args) {
            Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
            Directory.CreateDirectory(args[0]);
            try {
                foreach (float size in new [] {10F, 12.5F, 15F, 20F}) {
                    using (var form = new SetupForm(new [] {"--no-discover", "--no-start", "--no-startup", "--install-dir", Path.Combine(args[0], "synthetic-install")})) {
                        form.Show();Application.DoEvents();
                        form.Font = new Font("Malgun Gothic", size);
                        Application.DoEvents();
                        foreach (int page in new [] {0,1,2,3,4,5,6,7}) {
                            typeof(SetupForm).GetMethod("SetPage", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(form, new object[] {page});
                            Application.DoEvents();Check(form);CheckStepBar(form, size == 10F);CheckOverlap(form, size + "pt page " + page);CheckBounds(form, size + "pt page " + page);
                            // At the design size every page fits: scrollbars are for small screens only.
                            if (size == 10F) {
                                var viewport = (ScrollableControl)form.Controls.Find("PageViewport", true)[0];
                                if (viewport.VerticalScroll.Visible || viewport.HorizontalScroll.Visible)
                                    throw new Exception("Page " + page + " scrolls at the default window size: viewport=" + viewport.ClientSize + " needs=" + viewport.AutoScrollMinSize);
                            }
                            CaptureAsShown(form, Path.Combine(args[0], "font-" + size + "-page-" + page + ".png"));
                        }
                        // A Bridge start that failed, on both pages where the user meets it: the review page after the
                        // rollback, and the Chrome step of an installation that is already there.
                        var refused = new IOException("Windows refused to open port 65535.");
                        var statusLine = (Notice)form.Controls.Find("Status", true)[0];
                        foreach (int page in new [] {2,4}) {
                            typeof(SetupForm).GetMethod("SetPage", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(form, new object[] {page});
                            if (page == 4) form.ShowStartFailure(refused); else statusLine.Fail(Friendly.Message(refused) + "\r\n[뒤로]를 눌러 확인하고 다시 시도하세요.");
                            Application.DoEvents();Check(form);CheckOverlap(form, size + "pt failed start page " + page);CheckBounds(form, size + "pt failed start page " + page);CheckButton(form, "Back");
                            CaptureAsShown(form, Path.Combine(args[0], "font-" + size + "-failed-start-page-" + page + ".png"));
                        }
                        statusLine.Clear();
                        // The result of an update and of a removal that kept a modified file and skipped an item.
                        string install = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AgentBrowser");
                        // As the window's Shown handler does for a user: a window taller than the screen is fitted to it,
                        // and the page scrolls. Parts of a window outside the screen are not repainted for the picture.
                        var area = Screen.FromControl(form).WorkingArea; var fullSize = form.Size;
                        form.Size = new Size(Math.Min(form.Width, area.Width), Math.Min(form.Height, area.Height)); form.Location = area.Location; Application.DoEvents();
                        foreach (bool removal in new [] {false, true}) {
                            var plan = new InstallPlan {Next = removal ? null : new InstallState()};
                            plan.Kept.Add(new KeptCopy {Path = Path.Combine(install, "README-install.md"), KeptPath = Path.Combine(install, "README-install.user-modified-20261210-093015.md")});
                            plan.Kept.Add(new KeptCopy {Path = Path.Combine(install, "extension", "assets", "index.js"), KeptPath = Path.Combine(install, "extension", "assets", "index.user-modified-20261210-093015-1.js")});
                            if (removal) plan.Kept.Add(new KeptCopy {Path = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "AgentBrowser.lnk"), KeptPath = Path.Combine(install, "AgentBrowser.user-modified-20261210-093015.lnk")});
                            plan.Skipped.Add(new SkippedItem {Item = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".config", "opencode", "opencode.json"), Reason = "직접 수정한 browser MCP 항목이라 그대로 두었습니다."});
                            if (!removal) plan.Skipped.Add(new SkippedItem {Item = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "AgentBrowser.lnk"), Reason = "직접 수정한 자동 실행 바로 가기라 그대로 두었습니다."});
                            string text = (removal ? "제거 완료. 페어링·프로필 데이터와 OpenCode 설정의 다른 항목을 보존했습니다." : "설치 완료: 0.8.0\r\nChrome 확장 폴더: " + Path.Combine(install, "extension") + "\r\nChrome에서 확장을 로드 또는 새로고침하고 페어링하세요.") + InstallerEngine.Report(plan, install);
                            ((ComboBox)form.Controls.Find("Operation", true)[0]).SelectedIndex = removal ? 2 : 1;
                            typeof(SetupForm).GetMethod("ShowResult", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(form, new object[] {text, removal});
                            ((Notice)form.Controls.Find("Status", true)[0]).Text = removal ? "제거 완료." : "업데이트 완료. [다음]을 누르면 연결 확인을 이어서 진행합니다.";
                            Application.DoEvents();Check(form);CheckStepBar(form, size == 10F);CheckOverlap(form, size + "pt " + (removal ? "removal" : "update") + " result");CheckBounds(form, size + "pt " + (removal ? "removal" : "update") + " result");
                            var shown = (TextBox)form.Controls.Find("ChangePreview", true)[0];
                            if (!shown.Visible || !shown.Text.Contains("보관했습니다") || !shown.Text.Contains("건너뛴 항목")) throw new Exception("Result page does not show kept and skipped items");
                            Capture(form, Path.Combine(args[0], "font-" + size + "-" + (removal ? "removal" : "update") + "-result.png"));
                        }
                        ((ComboBox)form.Controls.Find("Operation", true)[0]).SelectedIndex = 0;
                        form.Size = fullSize;
                        typeof(SetupForm).GetMethod("SetPage", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(form, new object[] {7});
                        Application.DoEvents();
                        // The final page with both repair actions and an error in the status line: nothing may be clipped.
                        foreach (string name in new [] {"FixChrome", "FixRuntime"}) form.Controls.Find(name, true)[0].Visible = true;
                        var checks = (ListBox)form.Controls.Find("DoneChecks", true)[0];
                        checks.Items.Clear();
                        checks.Items.Add("✓ Bridge가 실행 중입니다.");
                        checks.Items.Add("✗ Chrome 확장이 연결되지 않았습니다. [Chrome 연결 단계로]를 누르세요.");
                        checks.Items.Add("✗ 저장된 실행 환경이 없습니다. [OpenCode 설정으로]를 누르세요.");
                        typeof(SetupForm).GetMethod("MarkDone", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(form, new object[] {false});
                        ((Notice)form.Controls.Find("Status", true)[0]).Fail(Friendly.Message(new IOException("An installed file was modified: " + Path.Combine(args[0], "synthetic-install", "extension", "manifest.json"))));
                        Application.DoEvents();Check(form);CheckBounds(form, size + "pt final actions");
                        foreach (string name in new [] {"FixChrome", "FixRuntime", "Recheck"}) CheckButton(form, name);
                        CaptureAsShown(form, Path.Combine(args[0], "font-" + size + "-final-actions.png"));
                        Exception dialogError=null;
                        using(var timer=new Timer{Interval=100}) {
                            timer.Tick+=delegate {
                                foreach(Form dialog in Application.OpenForms) {
                                    if(dialog==form)continue;
                                    timer.Stop();
                                    try {
                                        Check(dialog);CheckOverlap(dialog, size + "pt advanced");CheckBounds(dialog, size + "pt advanced");
                                        foreach (string name in new [] {"CancelAdvanced", "CloseAdvanced"}) {
                                            CheckButton(dialog, name);
                                            var b = dialog.Controls.Find(name, true)[0];
                                            var rect = dialog.RectangleToClient(b.RectangleToScreen(b.ClientRectangle));
                                            if (!dialog.ClientRectangle.Contains(rect)) throw new Exception("Dialog button clipped: " + name + " rect=" + rect + " client=" + dialog.ClientRectangle);
                                        }
                                        Capture(dialog, Path.Combine(args[0],"font-"+size+"-advanced.png"));
                                    }
                                    catch(Exception error){dialogError=error;}
                                    dialog.Close();break;
                                }
                            };
                            timer.Start();typeof(SetupForm).GetMethod("ShowAdvanced",BindingFlags.Instance|BindingFlags.NonPublic).Invoke(form,null);
                        }
                        if(dialogError!=null)throw dialogError;
                        form.ClientSize=new Size(720,520);form.PerformLayout();Application.DoEvents();
                        var next=form.Controls.Find("Cancel",true)[0];
                        if(!next.Visible||!form.ClientRectangle.Contains(form.RectangleToClient(next.RectangleToScreen(next.ClientRectangle))))throw new Exception("Navigation clipped on a small window: client="+form.ClientRectangle+" button="+form.RectangleToClient(next.RectangleToScreen(next.ClientRectangle))+" visible="+next.Visible+" parent="+next.Parent.Bounds+" footer="+next.Parent.Parent.Bounds+" bottom="+next.Parent.Parent.Parent.Bounds);
                        // The narrowest window the form allows still shows the steps on one line, the current one by name.
                        form.Width=form.MinimumSize.Width;form.PerformLayout();Application.DoEvents();CheckStepBar(form, false);
                        form.Width=form.MinimumSize.Width+400;form.PerformLayout();Application.DoEvents();CheckStepBar(form, size == 10F);
                        form.Close();Console.WriteLine("PASS setup pages, advanced settings and small-window navigation at " + size + "pt");
                    }
                }
                if (Overlaps.Count > 0) throw new Exception("Overlapping controls:\r\n" + String.Join("\r\n", Overlaps.Distinct()));
                if (OutOfBounds.Count > 0) throw new Exception("Text outside its parent or the window:\r\n" + String.Join("\r\n", OutOfBounds.Distinct()));
                return 0;
            } catch(Exception error) {Console.Error.WriteLine(error.Message);return 1;}
        }
    }
}
