// RoundHouse's process helper for Windows. lib/platform.js compiles it once, with the C# compiler that comes with
// Windows (.NET Framework 4), into <data>\bin. It does what Node cannot do itself:
//
//   sbproc start LOG CWD LINE   Starts an engine (LINE: its command line, base64 of UTF-8) with a console of its own that
//                               has no window, so the programs it starts in turn (Basalt's Python, a PyInstaller program's
//                               inner process) inherit that console and its output instead of opening a console window
//                               of their own where their output is lost. Standard output and error are appended to LOG,
//                               the input is empty. The engine gets its own process group (RoundHouse's Ctrl+C does not
//                               reach it) and, where Windows allows it, leaves any job RoundHouse runs in, so it keeps
//                               running when RoundHouse is ended. Prints "<pid> <creation time>" and then waits for the
//                               engine, appending "[roundhouse] exit code: N" to LOG when it ends.
//                               With JOB, the engine and everything it starts belong to a job object of that name
//                               ("Local\RoundHouse-<id>"), and the helper stays until that job is empty, so the name
//                               keeps working for "kill" even after the engine itself has ended.
//   sbproc kill JOB             Ends every process still in that job (helpers whose parent has ended included) and
//                               prints their ids. Exit code 3 when there is no such job.
//   sbproc ps                   Every process, one per line: "pid parent-pid creation-time name".
//   sbproc listen               Every listening TCP socket (IPv4 and IPv6), one per line: "port pid".
//
// Creation times are Windows file times (100 ns steps since 1601), 0 when the process cannot be asked.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

static class SbProc {
    const uint CREATE_NO_WINDOW = 0x08000000, CREATE_NEW_PROCESS_GROUP = 0x00000200, CREATE_UNICODE_ENVIRONMENT = 0x00000400,
        CREATE_BREAKAWAY_FROM_JOB = 0x01000000, EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
    const int STARTF_USESHOWWINDOW = 0x1, STARTF_USESTDHANDLES = 0x100;
    const uint GENERIC_READ = 0x80000000, FILE_APPEND_DATA = 0x4, SYNCHRONIZE = 0x00100000, SHARE_ALL = 0x7, OPEN_EXISTING = 3, OPEN_ALWAYS = 4;
    static readonly IntPtr INVALID = new IntPtr(-1);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFOEX {
        public int cb; public string lpReserved, lpDesktop, lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError, lpAttributeList;
    }
    [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
    [StructLayout(LayoutKind.Sequential)] struct SECURITY_ATTRIBUTES { public int nLength; public IntPtr lpSecurityDescriptor; public int bInheritHandle; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct PROCESSENTRY32 {
        public int dwSize, cntUsage, th32ProcessID; public IntPtr th32DefaultHeapID; public int th32ModuleID, cntThreads, th32ParentProcessID, pcPriClassBase, dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateFileW(string name, uint access, uint share, ref SECURITY_ATTRIBUTES sa, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attr, IntPtr value, IntPtr size, IntPtr prev, IntPtr retSize);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
    [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr h, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, int pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snap, ref PROCESSENTRY32 e);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snap, ref PROCESSENTRY32 e);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
    [DllImport("kernel32.dll")] static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);
    [DllImport("iphlpapi.dll")] static extern uint GetExtendedTcpTable(IntPtr table, ref int size, bool order, int af, int cls, int reserved);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObjectW(IntPtr sa, string name);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr OpenJobObjectW(uint access, bool inherit, string name);
    [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")] static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int cls, IntPtr info, int size);
    [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr job, int cls, IntPtr info, int size, IntPtr ret);
    [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetLogicalProcessorInformationEx(int relation, IntPtr buffer, ref int size);

    // A job for the engine's whole tree. It allows leaving it (a program that starts a server meant to outlive it may ask
    // to), and nothing is ended when its last handle closes: only "kill" ends what is in it.
    static IntPtr MakeJob(string name) {
        IntPtr job = CreateJobObjectW(IntPtr.Zero, name);
        if (job == IntPtr.Zero) return IntPtr.Zero;
        int size = IntPtr.Size == 8 ? 144 : 112;                            // JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        IntPtr info = Marshal.AllocHGlobal(size);
        for (int i = 0; i < size; i++) Marshal.WriteByte(info, i, 0);
        Marshal.WriteInt32(info, 16, 0x800);                                 // LimitFlags = JOB_OBJECT_LIMIT_BREAKAWAY_OK
        SetInformationJobObject(job, 9, info, size);
        Marshal.FreeHGlobal(info);
        return job;
    }
    // The ids of the processes in a job now.
    static List<int> JobPids(IntPtr job) {
        var list = new List<int>();
        int size = 8 + 4096 * IntPtr.Size;                                   // JOBOBJECT_BASIC_PROCESS_ID_LIST
        IntPtr buf = Marshal.AllocHGlobal(size);
        try {
            if (QueryInformationJobObject(job, 3, buf, size, IntPtr.Zero)) {
                int n = Marshal.ReadInt32(buf, 4);
                for (int i = 0; i < n; i++) list.Add((int) Marshal.ReadIntPtr(buf, 8 + i * IntPtr.Size).ToInt64());
            }
        } finally { Marshal.FreeHGlobal(buf); }
        return list;
    }

    static int Kill(string name) {
        IntPtr job = OpenJobObjectW(0x1F001F, false, name);                  // JOB_OBJECT_ALL_ACCESS
        if (job == IntPtr.Zero) return 3;
        var pids = JobPids(job);
        TerminateJobObject(job, 1);
        Console.Out.Write(string.Join(" ", pids.ConvertAll(p => p.ToString()).ToArray()) + "\n");
        CloseHandle(job);
        return 0;
    }

    static int Main(string[] a) {
        try {
            if ((a.Length == 4 || a.Length == 5) && a[0] == "start") return Start(a[1], a[2], Encoding.UTF8.GetString(Convert.FromBase64String(a[3])), a.Length == 5 ? a[4] : "");
            if (a.Length == 2 && a[0] == "kill") return Kill(a[1]);
            if (a.Length == 1 && a[0] == "ps") return Ps();
            if (a.Length == 1 && a[0] == "listen") return Listen();
            if (a.Length == 1 && a[0] == "cores") return Cores();
        } catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; }
        Console.Error.WriteLine("usage: sbproc start LOG CWD LINE [JOB] | kill JOB | ps | listen | cores");
        return 2;
    }

    static long Created(IntPtr h) { long c, x, k, u; return GetProcessTimes(h, out c, out x, out k, out u) ? c : 0; }

    static int Start(string log, string cwd, string line, string jobName) {
        IntPtr job = jobName.Length > 0 ? MakeJob(jobName) : IntPtr.Zero;
        var sa = new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)), bInheritHandle = 1 };
        // the helper's own standard handles (pipes to RoundHouse) must not reach the engine
        foreach (int std in new[] { -10, -11, -12 }) SetHandleInformation(GetStdHandle(std), 1, 0);
        IntPtr input = CreateFileW("NUL", GENERIC_READ, SHARE_ALL, ref sa, OPEN_EXISTING, 0x80, IntPtr.Zero);
        IntPtr output = log.Length > 0 ? CreateFileW(log, FILE_APPEND_DATA | SYNCHRONIZE, SHARE_ALL, ref sa, OPEN_ALWAYS, 0x80, IntPtr.Zero)
                                       : CreateFileW("NUL", 0x40000000, SHARE_ALL, ref sa, OPEN_EXISTING, 0x80, IntPtr.Zero);
        if (input == INVALID || output == INVALID) { Console.Error.WriteLine("The log file " + log + " could not be opened (error " + Marshal.GetLastWin32Error() + ")."); return 1; }

        // only these two handles are inherited, whatever else this process holds
        IntPtr size = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
        IntPtr list = Marshal.AllocHGlobal(size);
        if (!InitializeProcThreadAttributeList(list, 1, 0, ref size)) { Console.Error.WriteLine("InitializeProcThreadAttributeList failed (error " + Marshal.GetLastWin32Error() + ")."); return 1; }
        IntPtr handles = Marshal.AllocHGlobal(IntPtr.Size * 2);
        Marshal.WriteIntPtr(handles, 0, input); Marshal.WriteIntPtr(handles, IntPtr.Size, output);
        if (!UpdateProcThreadAttribute(list, 0, new IntPtr(0x20002), handles, new IntPtr(IntPtr.Size * 2), IntPtr.Zero, IntPtr.Zero)) { Console.Error.WriteLine("UpdateProcThreadAttribute failed (error " + Marshal.GetLastWin32Error() + ")."); return 1; }

        var si = new STARTUPINFOEX { cb = Marshal.SizeOf(typeof(STARTUPINFOEX)), dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW, wShowWindow = 0,
            hStdInput = input, hStdOutput = output, hStdError = output, lpAttributeList = list };
        // started suspended, so it is in the job before it can start anything
        uint flags = CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT | 0x4;
        PROCESS_INFORMATION pi;
        bool ok = CreateProcessW(null, new StringBuilder(line, line.Length + 1), IntPtr.Zero, IntPtr.Zero, true, flags | CREATE_BREAKAWAY_FROM_JOB, IntPtr.Zero, cwd.Length > 0 ? cwd : null, ref si, out pi);
        int err = ok ? 0 : Marshal.GetLastWin32Error();
        if (!ok && err == 5) {            // a job that does not allow leaving it: start inside it, as before
            ok = CreateProcessW(null, new StringBuilder(line, line.Length + 1), IntPtr.Zero, IntPtr.Zero, true, flags, IntPtr.Zero, cwd.Length > 0 ? cwd : null, ref si, out pi);
            err = ok ? 0 : Marshal.GetLastWin32Error();
        }
        DeleteProcThreadAttributeList(list);
        CloseHandle(input); CloseHandle(output);
        if (!ok) { Console.Error.WriteLine(new System.ComponentModel.Win32Exception(err).Message + " (error " + err + ")"); return 1; }
        if (job != IntPtr.Zero && !AssignProcessToJobObject(job, pi.hProcess)) { CloseHandle(job); job = IntPtr.Zero; }
        ResumeThread(pi.hThread);
        CloseHandle(pi.hThread);

        var stdout = Console.OpenStandardOutput();
        byte[] said = Encoding.ASCII.GetBytes(pi.dwProcessId + " " + Created(pi.hProcess) + "\n");
        stdout.Write(said, 0, said.Length); stdout.Flush(); stdout.Close();
        CloseHandle(GetStdHandle(-11)); CloseHandle(GetStdHandle(-12));

        WaitForSingleObject(pi.hProcess, 0xFFFFFFFF);
        uint code; GetExitCodeProcess(pi.hProcess, out code);
        CloseHandle(pi.hProcess);
        for (int i = 0; log.Length > 0 && i < 20; i++) {
            try {
                using (var f = new FileStream(log, FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete)) {
                    byte[] b = Encoding.ASCII.GetBytes("\n[roundhouse] exit code: " + code + "\n"); f.Write(b, 0, b.Length);
                }
                break;
            } catch (IOException) { System.Threading.Thread.Sleep(250); }
            catch (UnauthorizedAccessException) { break; }
        }
        // what the engine started may still run (a launcher's server, a helper whose parent has ended): the job's name
        // stays valid until they have gone, so they can still be ended by name
        while (job != IntPtr.Zero && JobPids(job).Count > 0) System.Threading.Thread.Sleep(1000);
        return 0;
    }

    static int Ps() {
        IntPtr snap = CreateToolhelp32Snapshot(2, 0);
        if (snap == INVALID) return 1;
        var sb = new StringBuilder();
        var e = new PROCESSENTRY32 { dwSize = Marshal.SizeOf(typeof(PROCESSENTRY32)) };
        for (bool more = Process32FirstW(snap, ref e); more; more = Process32NextW(snap, ref e)) {
            long created = 0;
            IntPtr h = OpenProcess(0x1000, false, e.th32ProcessID);       // PROCESS_QUERY_LIMITED_INFORMATION
            if (h != IntPtr.Zero) { created = Created(h); CloseHandle(h); }
            sb.Append(e.th32ProcessID).Append(' ').Append(e.th32ParentProcessID).Append(' ').Append(created).Append(' ').Append(e.szExeFile).Append('\n');
        }
        CloseHandle(snap);
        var o = Console.OpenStandardOutput(); byte[] b = Encoding.UTF8.GetBytes(sb.ToString()); o.Write(b, 0, b.Length); o.Flush();
        return 0;
    }

    // One line for each real core of the processor: its efficiency class (higher is faster; all 0 when the cores are alike).
    static int Cores() {
        int size = 0;
        GetLogicalProcessorInformationEx(0, IntPtr.Zero, ref size);         // RelationProcessorCore
        if (size <= 0) return 1;
        var sb = new StringBuilder(); IntPtr buf = Marshal.AllocHGlobal(size);
        try {
            if (!GetLogicalProcessorInformationEx(0, buf, ref size)) return 1;
            for (int at = 0; at + 10 <= size;) {
                int len = Marshal.ReadInt32(buf, at + 4); if (len <= 0) break;
                if (Marshal.ReadInt32(buf, at) == 0) sb.Append(Marshal.ReadByte(buf, at + 9)).Append('\n');
                at += len;
            }
        } finally { Marshal.FreeHGlobal(buf); }
        var o = Console.OpenStandardOutput(); byte[] b = Encoding.ASCII.GetBytes(sb.ToString()); o.Write(b, 0, b.Length); o.Flush();
        return 0;
    }

    static int Listen() {
        var sb = new StringBuilder();
        foreach (int af in new[] { 2, 23 }) {                               // AF_INET, AF_INET6
            int size = 0;
            GetExtendedTcpTable(IntPtr.Zero, ref size, false, af, 3, 0);    // TCP_TABLE_OWNER_PID_LISTENER
            IntPtr buf = Marshal.AllocHGlobal(size + 4096); size += 4096;
            try {
                if (GetExtendedTcpTable(buf, ref size, false, af, 3, 0) != 0) continue;
                int n = Marshal.ReadInt32(buf);
                int row = af == 2 ? 24 : 56, portAt = af == 2 ? 8 : 20, pidAt = af == 2 ? 20 : 52;
                for (int i = 0; i < n; i++) {
                    IntPtr r = new IntPtr(buf.ToInt64() + 4 + (long) i * row);
                    int p = Marshal.ReadInt32(r, portAt);
                    int port = ((p & 0xFF) << 8) | ((p >> 8) & 0xFF);
                    sb.Append(port).Append(' ').Append(Marshal.ReadInt32(r, pidAt)).Append('\n');
                }
            } finally { Marshal.FreeHGlobal(buf); }
        }
        var o = Console.OpenStandardOutput(); byte[] b = Encoding.ASCII.GetBytes(sb.ToString()); o.Write(b, 0, b.Length); o.Flush();
        return 0;
    }
}
