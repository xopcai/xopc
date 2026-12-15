using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

internal static class SleepHelper
{
    private const string HelperVersion = "1";
    private const uint ErrorSuccess = 0;
    private const uint ErrorAccessDenied = 5;
    private const uint LidActionDoNothing = 0;

    private static Guid GuidSystemButtonSubgroup = new Guid("4f971e89-eebd-4455-a8de-9e59040e7347");
    private static Guid GuidLidCloseAction = new Guid("5ca83367-6e45-459f-a27b-476b1d01c936");

    private static int restoredFlag = 0;
    private static bool hasGuardTarget = false;
    private static Guid guardSchemeGuid = Guid.Empty;
    private static uint guardPreviousAcLidAction = 1;
    private static string guardBackupFile = null;

    [DllImport("powrprof.dll", SetLastError = true)]
    private static extern uint PowerGetActiveScheme(IntPtr userRootPowerKey, out IntPtr activePolicyGuid);

    [DllImport("powrprof.dll", SetLastError = true)]
    private static extern uint PowerReadACValueIndex(
        IntPtr rootPowerKey,
        ref Guid schemeGuid,
        ref Guid subGroupOfPowerSettingsGuid,
        ref Guid powerSettingGuid,
        out uint acValueIndex);

    [DllImport("powrprof.dll", SetLastError = true)]
    private static extern uint PowerWriteACValueIndex(
        IntPtr rootPowerKey,
        ref Guid schemeGuid,
        ref Guid subGroupOfPowerSettingsGuid,
        ref Guid powerSettingGuid,
        uint acValueIndex);

    [DllImport("powrprof.dll", SetLastError = true)]
    private static extern uint PowerSetActiveScheme(IntPtr userRootPowerKey, ref Guid schemeGuid);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr LocalFree(IntPtr hMem);

    public static int Main(string[] args)
    {
        if (args == null || args.Length == 0)
        {
            Console.Error.WriteLine("ERR MISSING_ARGS");
            return 2;
        }

        string mode = args[0];
        if (mode == "--version")
        {
            Console.WriteLine(HelperVersion);
            return 0;
        }

        if (mode == "--restore")
        {
            string backupPath = ReadArgValue(args, "--backup-file");
            if (string.IsNullOrEmpty(backupPath))
            {
                Console.Error.WriteLine("ERR MISSING_BACKUP_FILE");
                return 2;
            }
            return RunRestore(backupPath);
        }

        if (mode == "--guard")
        {
            string pidText = ReadArgValue(args, "--parent-pid");
            string backupPath = ReadArgValue(args, "--backup-file");
            int parentPid;
            if (string.IsNullOrEmpty(pidText) || !int.TryParse(pidText, NumberStyles.Integer, CultureInfo.InvariantCulture, out parentPid) || parentPid <= 0)
            {
                Console.Error.WriteLine("ERR INVALID_PARENT_PID");
                return 2;
            }
            if (string.IsNullOrEmpty(backupPath))
            {
                Console.Error.WriteLine("ERR MISSING_BACKUP_FILE");
                return 2;
            }
            return RunGuard(parentPid, backupPath);
        }

        Console.Error.WriteLine("ERR UNKNOWN_MODE");
        return 2;
    }

    private static string ReadArgValue(string[] args, string flag)
    {
        for (int i = 0; i < args.Length - 1; i++)
        {
            if (string.Equals(args[i], flag, StringComparison.Ordinal))
            {
                return args[i + 1];
            }
        }
        return null;
    }

    private static uint GetActiveScheme(out Guid schemeGuid)
    {
        schemeGuid = Guid.Empty;
        IntPtr ptr = IntPtr.Zero;
        uint rc = PowerGetActiveScheme(IntPtr.Zero, out ptr);
        if (rc != ErrorSuccess || ptr == IntPtr.Zero)
        {
            return rc == ErrorSuccess ? 1u : rc;
        }
        try
        {
            schemeGuid = (Guid)Marshal.PtrToStructure(ptr, typeof(Guid));
            return ErrorSuccess;
        }
        finally
        {
            LocalFree(ptr);
        }
    }

    private static bool TryReadBackup(string backupPath, out Guid schemeGuid, out uint previousAction)
    {
        schemeGuid = Guid.Empty;
        previousAction = 1;
        try
        {
            if (!File.Exists(backupPath))
            {
                return false;
            }
            string raw = File.ReadAllText(backupPath, Encoding.UTF8);
            Match guidMatch = Regex.Match(raw, "\"schemeGuid\"\\s*:\\s*\"([0-9a-fA-F\\-]+)\"");
            Match actionMatch = Regex.Match(raw, "\"previousAcLidAction\"\\s*:\\s*(\\d+)");
            if (!guidMatch.Success || !actionMatch.Success)
            {
                return false;
            }
            schemeGuid = new Guid(guidMatch.Groups[1].Value);
            previousAction = uint.Parse(actionMatch.Groups[1].Value, CultureInfo.InvariantCulture);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static void WriteBackup(string backupPath, Guid schemeGuid, uint previousAction)
    {
        string dir = Path.GetDirectoryName(backupPath);
        if (!string.IsNullOrEmpty(dir))
        {
            Directory.CreateDirectory(dir);
        }
        string json = string.Format(
            CultureInfo.InvariantCulture,
            "{{\"schemeGuid\":\"{0}\",\"previousAcLidAction\":{1}}}\n",
            schemeGuid.ToString("D"),
            previousAction);
        File.WriteAllText(backupPath, json, new UTF8Encoding(false));
    }

    private static void DeleteBackupQuietly(string backupPath)
    {
        try
        {
            if (!string.IsNullOrEmpty(backupPath) && File.Exists(backupPath))
            {
                File.Delete(backupPath);
            }
        }
        catch
        {
            // Best-effort cleanup.
        }
    }

    private static uint ApplyAcLidAction(Guid schemeGuid, uint actionValue)
    {
        Guid scheme = schemeGuid;
        Guid subgroup = GuidSystemButtonSubgroup;
        Guid setting = GuidLidCloseAction;
        uint rc = PowerWriteACValueIndex(IntPtr.Zero, ref scheme, ref subgroup, ref setting, actionValue);
        if (rc != ErrorSuccess)
        {
            return rc;
        }
        return PowerSetActiveScheme(IntPtr.Zero, ref scheme);
    }

    private static void RestoreGuardTargetOnce()
    {
        if (!hasGuardTarget)
        {
            return;
        }
        if (Interlocked.Exchange(ref restoredFlag, 1) != 0)
        {
            return;
        }
        uint rc = ApplyAcLidAction(guardSchemeGuid, guardPreviousAcLidAction);
        if (rc == ErrorSuccess)
        {
            DeleteBackupQuietly(guardBackupFile);
        }
    }

    private static int RunRestore(string backupPath)
    {
        Guid schemeGuid;
        uint previousAction;
        if (!TryReadBackup(backupPath, out schemeGuid, out previousAction))
        {
            DeleteBackupQuietly(backupPath);
            Console.WriteLine("OK NO_BACKUP");
            return 0;
        }

        uint rc = ApplyAcLidAction(schemeGuid, previousAction);
        if (rc != ErrorSuccess)
        {
            Console.Error.WriteLine(FormatErrorCode("RESTORE_FAILED", rc));
            return rc == ErrorAccessDenied ? 5 : 1;
        }
        DeleteBackupQuietly(backupPath);
        Console.WriteLine("OK RESTORED");
        return 0;
    }

    private static int RunGuard(int parentPid, string backupPath)
    {
        Guid activeScheme;
        uint schemeRc = GetActiveScheme(out activeScheme);
        if (schemeRc != ErrorSuccess)
        {
            Console.Error.WriteLine(FormatErrorCode("GET_SCHEME_FAILED", schemeRc));
            return 1;
        }

        Guid schemeToRestore = activeScheme;
        uint previousAction;
        bool wroteNewBackup = false;
        Guid existingBackupScheme;
        uint existingBackupAction;
        if (TryReadBackup(backupPath, out existingBackupScheme, out existingBackupAction))
        {
            if (existingBackupScheme == activeScheme)
            {
                schemeToRestore = existingBackupScheme;
                previousAction = existingBackupAction;
            }
            else
            {
                // Restore the stale scheme first before switching the newly active scheme.
                ApplyAcLidAction(existingBackupScheme, existingBackupAction);
                DeleteBackupQuietly(backupPath);
                uint readRc = ReadAcLidAction(activeScheme, out previousAction);
                if (readRc != ErrorSuccess)
                {
                    Console.Error.WriteLine(FormatErrorCode("READ_FAILED", readRc));
                    return readRc == ErrorAccessDenied ? 5 : 1;
                }
                WriteBackup(backupPath, activeScheme, previousAction);
                wroteNewBackup = true;
            }
        }
        else
        {
            uint readRc = ReadAcLidAction(activeScheme, out previousAction);
            if (readRc != ErrorSuccess)
            {
                Console.Error.WriteLine(FormatErrorCode("READ_FAILED", readRc));
                return readRc == ErrorAccessDenied ? 5 : 1;
            }
            WriteBackup(backupPath, activeScheme, previousAction);
            wroteNewBackup = true;
        }

        guardSchemeGuid = schemeToRestore;
        guardPreviousAcLidAction = previousAction;
        guardBackupFile = backupPath;
        hasGuardTarget = true;

        uint applyRc = ApplyAcLidAction(activeScheme, LidActionDoNothing);
        if (applyRc != ErrorSuccess)
        {
            hasGuardTarget = false;
            if (wroteNewBackup)
            {
                DeleteBackupQuietly(backupPath);
            }
            Console.Error.WriteLine(FormatErrorCode("APPLY_FAILED", applyRc));
            return applyRc == ErrorAccessDenied ? 5 : 1;
        }

        ManualResetEvent stopEvent = new ManualResetEvent(false);

        AppDomain.CurrentDomain.ProcessExit += delegate
        {
            RestoreGuardTargetOnce();
        };
        Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e)
        {
            e.Cancel = true;
            SignalStop(stopEvent);
        };

        Thread stdinThread = new Thread(delegate()
        {
            try
            {
                string line;
                while ((line = Console.ReadLine()) != null)
                {
                    if (string.Equals(line.Trim(), "STOP", StringComparison.OrdinalIgnoreCase))
                    {
                        break;
                    }
                }
            }
            catch
            {
                // Pipe closed.
            }
            SignalStop(stopEvent);
        });
        stdinThread.IsBackground = true;
        stdinThread.Start();

        Thread parentWatchThread = new Thread(delegate()
        {
            try
            {
                using (Process parent = Process.GetProcessById(parentPid))
                {
                    parent.WaitForExit();
                }
            }
            catch
            {
                // Parent already exited or cannot be opened.
            }
            SignalStop(stopEvent);
        });
        parentWatchThread.IsBackground = true;
        parentWatchThread.Start();

        Console.WriteLine(string.Format(
            CultureInfo.InvariantCulture,
            "READY {0} {1}",
            activeScheme.ToString("D"),
            previousAction));
        Console.Out.Flush();

        try
        {
            stopEvent.WaitOne();
        }
        finally
        {
            RestoreGuardTargetOnce();
        }

        Console.WriteLine("OK RESTORED");
        Console.Out.Flush();
        return 0;
    }

    private static void SignalStop(ManualResetEvent stopEvent)
    {
        try
        {
            stopEvent.Set();
        }
        catch (ObjectDisposedException)
        {
            // Already exiting.
        }
    }

    private static uint ReadAcLidAction(Guid schemeGuid, out uint acValue)
    {
        Guid scheme = schemeGuid;
        Guid subgroup = GuidSystemButtonSubgroup;
        Guid setting = GuidLidCloseAction;
        return PowerReadACValueIndex(IntPtr.Zero, ref scheme, ref subgroup, ref setting, out acValue);
    }

    private static string FormatErrorCode(string prefix, uint rc)
    {
        if (rc == ErrorAccessDenied)
        {
            return "ERR ACCESS_DENIED";
        }
        return string.Format(CultureInfo.InvariantCulture, "ERR {0} {1}", prefix, rc);
    }
}
