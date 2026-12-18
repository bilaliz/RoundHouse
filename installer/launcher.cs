// Switchboard.exe: opens Switchboard the same way the shortcut from make-shortcut.ps1 does (launch.ps1, hidden), so the
// Start menu, the desktop and "Open with" have a real program to point at. It passes nothing else on.
using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

static class Launcher {
  [STAThread]
  static int Main() {
    string root = Path.GetDirectoryName(Application.ExecutablePath);
    string script = Path.Combine(root, "launch.ps1");
    if (!File.Exists(script)) {
      MessageBox.Show("Switchboard is incomplete: launch.ps1 is missing. Reinstall Switchboard.", "Switchboard", MessageBoxButtons.OK, MessageBoxIcon.Warning);
      return 1;
    }
    string ps = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "WindowsPowerShell", "v1.0", "powershell.exe");
    var info = new ProcessStartInfo(ps, "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + script + "\"") {
      UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = root,
    };
    Process.Start(info);
    return 0;
  }
}
