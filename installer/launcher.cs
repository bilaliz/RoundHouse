// RoundHouse.exe: opens RoundHouse with launch.ps1, hidden, so the Start menu, the desktop and "Open with" have a real
// program to point at. launch.ps1 says in a window what went wrong and then ends with 3; when it cannot even run (a rule
// of the organisation against scripts, a broken PowerShell), this says so, so a double-click never does nothing at all.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyTitle("RoundHouse")]
[assembly: AssemblyProduct("RoundHouse")]
[assembly: AssemblyDescription("Start any local model on any engine")]

static class Launcher {
  static int Problem(string text) {
    if (Environment.GetEnvironmentVariable("ROUNDHOUSE_NO_DIALOG") == null) MessageBox.Show(text, "RoundHouse", MessageBoxButtons.OK, MessageBoxIcon.Warning);
    return 1;
  }

  [STAThread]
  static int Main() {
    string root = Path.GetDirectoryName(Application.ExecutablePath);
    string script = Path.Combine(root, "launch.ps1");
    if (!File.Exists(script)) return Problem("RoundHouse is incomplete: launch.ps1 is missing. Install RoundHouse again.");
    string ps = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "WindowsPowerShell", "v1.0", "powershell.exe");
    var info = new ProcessStartInfo(ps, "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + script + "\"") {
      UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = root,
    };
    try {
      using (var p = Process.Start(info)) {
        p.WaitForExit();
        if (p.ExitCode == 0) return 0;
        if (p.ExitCode == 3) return 3;
        return Problem("RoundHouse could not be opened: Windows PowerShell stopped with code " + p.ExitCode + ". If your organisation does not allow scripts on this computer, ask them to allow this one:\n" + script);
      }
    } catch (Exception e) { return Problem("RoundHouse could not be opened: " + e.Message); }
  }
}
