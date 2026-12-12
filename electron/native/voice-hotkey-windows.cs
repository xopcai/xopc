using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

internal static class VoiceHotkeyHelper
{
    private const int WhKeyboardLl = 13;
    private const int WmKeyDown = 0x0100;
    private const int WmKeyUp = 0x0101;
    private const int WmSysKeyDown = 0x0104;
    private const int WmSysKeyUp = 0x0105;
    private const int VkControl = 0x11;
    private const int VkShift = 0x10;
    private const int VkMenu = 0x12;
    private const int VkLMenu = 0xA4;
    private const int VkRMenu = 0xA5;
    private const int VkLWin = 0x5B;
    private const int VkRWin = 0x5C;
    private const int HoldDelayMs = 300;
    private const uint InputMouse = 0;
    private const uint MouseEventfWheel = 0x0800;
    private const uint GaRoot = 2;
    private const uint SrcCopy = 0x00CC0020;
    private const uint BiRgb = 0;
    private const uint DibRgbColors = 0;

    private static readonly byte[] FrameMagic = new byte[] { 0x58, 0x4F, 0x50, 0x43 }; // "XOPC"
    private static readonly LowLevelKeyboardProc HookProc = OnKeyboardEvent;
    private static IntPtr hook = IntPtr.Zero;
    private static bool altIsDown;
    private static bool chorded;
    private static bool holdTriggered;
    private static Timer holdTimer;
    private static byte[] captureBuffer = new byte[0];

    public static void Main(string[] args)
    {
        if (args != null && args.Length >= 1)
        {
            if (args[0] == "--scroll-session")
            {
                RunScrollSession();
                return;
            }
            if (args[0] == "--scroll" && args.Length >= 4)
            {
                EnableDpiAwareness();
                int x;
                int y;
                int delta;
                if (!int.TryParse(args[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out x) ||
                    !int.TryParse(args[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out y) ||
                    !int.TryParse(args[3], NumberStyles.Integer, CultureInfo.InvariantCulture, out delta))
                {
                    Console.WriteLine("{\"ok\":false,\"reason\":\"invalid_args\"}");
                    Environment.Exit(2);
                }
                SetCursorPos(x, y);
                bool ok = SendMouseWheel(delta);
                Console.WriteLine(ok ? "{\"ok\":true}" : "{\"ok\":false}");
                return;
            }
        }

        using (Process process = Process.GetCurrentProcess())
        using (ProcessModule module = process.MainModule)
        {
            hook = SetWindowsHookEx(WhKeyboardLl, HookProc, GetModuleHandle(module.ModuleName), 0);
        }
        if (hook == IntPtr.Zero)
        {
            Environment.Exit(2);
        }

        MSG message;
        while (GetMessage(out message, IntPtr.Zero, 0, 0) > 0)
        {
            TranslateMessage(ref message);
            DispatchMessage(ref message);
        }
        UnhookWindowsHookEx(hook);
    }

    private static void EnableDpiAwareness()
    {
        try
        {
            IntPtr prev = SetThreadDpiAwarenessContext(new IntPtr(-4));
            if (prev != IntPtr.Zero) return;
        }
        catch { }

        try
        {
            IntPtr prev = SetThreadDpiAwarenessContext(new IntPtr(-3));
            if (prev != IntPtr.Zero) return;
        }
        catch { }

        try
        {
            SetProcessDPIAware();
        }
        catch { }
    }

    private static bool SendMouseWheel(int delta)
    {
        INPUT[] inputs = new INPUT[1];
        inputs[0].type = InputMouse;
        inputs[0].u.mi.dx = 0;
        inputs[0].u.mi.dy = 0;
        inputs[0].u.mi.mouseData = unchecked((uint)delta);
        inputs[0].u.mi.dwFlags = MouseEventfWheel;
        inputs[0].u.mi.time = 0;
        inputs[0].u.mi.dwExtraInfo = UIntPtr.Zero;

        uint sent = SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
        if (sent == 1) return true;

        mouse_event(MouseEventfWheel, 0, 0, delta, UIntPtr.Zero);
        return true;
    }

    private static bool FocusWindowAt(int x, int y, uint excludePid)
    {
        POINT pt;
        pt.X = x;
        pt.Y = y;
        IntPtr hwnd = WindowFromPoint(pt);
        if (hwnd == IntPtr.Zero) return false;
        IntPtr root = GetAncestor(hwnd, GaRoot);
        if (root != IntPtr.Zero) hwnd = root;
        if (!IsWindow(hwnd)) return false;

        uint pid = 0;
        GetWindowThreadProcessId(hwnd, out pid);
        if (excludePid > 0 && pid == excludePid) return false;

        return SetForegroundWindow(hwnd);
    }

    private static int CaptureRegionBgra(int x, int y, int width, int height)
    {
        if (width <= 0 || height <= 0 || width > 16384 || height > 16384) return -1;
        long totalBytesLong = (long)width * (long)height * 4L;
        if (totalBytesLong <= 0 || totalBytesLong > 128L * 1024L * 1024L) return -1;
        int totalBytes = (int)totalBytesLong;

        IntPtr hdcScreen = GetDC(IntPtr.Zero);
        if (hdcScreen == IntPtr.Zero) return -1;
        IntPtr hdcMem = IntPtr.Zero;
        IntPtr hBitmap = IntPtr.Zero;
        IntPtr hOld = IntPtr.Zero;

        try
        {
            hdcMem = CreateCompatibleDC(hdcScreen);
            if (hdcMem == IntPtr.Zero) return -1;

            hBitmap = CreateCompatibleBitmap(hdcScreen, width, height);
            if (hBitmap == IntPtr.Zero) return -1;

            hOld = SelectObject(hdcMem, hBitmap);
            if (hOld == IntPtr.Zero) return -1;

            if (!BitBlt(hdcMem, 0, 0, width, height, hdcScreen, x, y, SrcCopy))
            {
                return -1;
            }

            if (captureBuffer.Length < totalBytes)
            {
                captureBuffer = new byte[totalBytes];
            }

            BITMAPINFO bmi = new BITMAPINFO();
            bmi.bmiHeader.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
            bmi.bmiHeader.biWidth = width;
            bmi.bmiHeader.biHeight = -height;
            bmi.bmiHeader.biPlanes = 1;
            bmi.bmiHeader.biBitCount = 32;
            bmi.bmiHeader.biCompression = BiRgb;

            int lines = GetDIBits(hdcMem, hBitmap, 0, (uint)height, captureBuffer, ref bmi, DibRgbColors);
            if (lines == 0) return -1;
            return totalBytes;
        }
        finally
        {
            if (hOld != IntPtr.Zero && hdcMem != IntPtr.Zero) SelectObject(hdcMem, hOld);
            if (hBitmap != IntPtr.Zero) DeleteObject(hBitmap);
            if (hdcMem != IntPtr.Zero) DeleteDC(hdcMem);
            ReleaseDC(IntPtr.Zero, hdcScreen);
        }
    }

    private static void WriteFrame(Stream output, byte status, byte[] payload, int length)
    {
        byte[] header = new byte[9];
        header[0] = FrameMagic[0];
        header[1] = FrameMagic[1];
        header[2] = FrameMagic[2];
        header[3] = FrameMagic[3];
        header[4] = status;
        header[5] = (byte)(length & 0xFF);
        header[6] = (byte)((length >> 8) & 0xFF);
        header[7] = (byte)((length >> 16) & 0xFF);
        header[8] = (byte)((length >> 24) & 0xFF);
        output.Write(header, 0, header.Length);
        if (payload != null && length > 0)
        {
            output.Write(payload, 0, length);
        }
        output.Flush();
    }

    private static void RunScrollSession()
    {
        EnableDpiAwareness();
        Stream output = Console.OpenStandardOutput();
        string line;
        while ((line = Console.In.ReadLine()) != null)
        {
            string trimmed = line.Trim();
            if (trimmed.Length == 0) continue;
            string[] parts = trimmed.Split(' ');
            string cmd = parts[0];

            if (cmd == "QUIT")
            {
                WriteFrame(output, 1, null, 0);
                break;
            }
            if (cmd == "PING")
            {
                WriteFrame(output, 1, null, 0);
                continue;
            }
            if (cmd == "MOVE" && parts.Length >= 3)
            {
                int x;
                int y;
                bool ok =
                    int.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out x) &&
                    int.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out y) &&
                    SetCursorPos(x, y);
                WriteFrame(output, ok ? (byte)1 : (byte)0, null, 0);
                continue;
            }
            if (cmd == "FOCUS" && parts.Length >= 4)
            {
                int x;
                int y;
                uint excludePid;
                bool ok =
                    int.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out x) &&
                    int.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out y) &&
                    uint.TryParse(parts[3], NumberStyles.Integer, CultureInfo.InvariantCulture, out excludePid) &&
                    FocusWindowAt(x, y, excludePid);
                WriteFrame(output, ok ? (byte)1 : (byte)0, null, 0);
                continue;
            }
            if (cmd == "WHEEL" && parts.Length >= 5)
            {
                int x;
                int y;
                int delta;
                int moveCursor;
                bool parsed =
                    int.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out x) &&
                    int.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out y) &&
                    int.TryParse(parts[3], NumberStyles.Integer, CultureInfo.InvariantCulture, out delta) &&
                    int.TryParse(parts[4], NumberStyles.Integer, CultureInfo.InvariantCulture, out moveCursor);
                if (!parsed)
                {
                    WriteFrame(output, 0, null, 0);
                    continue;
                }
                if (moveCursor != 0)
                {
                    SetCursorPos(x, y);
                }
                bool ok = SendMouseWheel(delta);
                WriteFrame(output, ok ? (byte)1 : (byte)0, null, 0);
                continue;
            }
            if (cmd == "CAPTURE" && parts.Length >= 5)
            {
                int x;
                int y;
                int w;
                int h;
                bool parsed =
                    int.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out x) &&
                    int.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out y) &&
                    int.TryParse(parts[3], NumberStyles.Integer, CultureInfo.InvariantCulture, out w) &&
                    int.TryParse(parts[4], NumberStyles.Integer, CultureInfo.InvariantCulture, out h);
                if (!parsed)
                {
                    WriteFrame(output, 0, null, 0);
                    continue;
                }
                int bytes = CaptureRegionBgra(x, y, w, h);
                if (bytes > 0)
                {
                    WriteFrame(output, 1, captureBuffer, bytes);
                }
                else
                {
                    WriteFrame(output, 0, null, 0);
                }
                continue;
            }

            WriteFrame(output, 0, null, 0);
        }
    }

    private static IntPtr OnKeyboardEvent(int code, IntPtr message, IntPtr data)
    {
        if (code >= 0)
        {
            int kind = message.ToInt32();
            bool isDown = kind == WmKeyDown || kind == WmSysKeyDown;
            bool isUp = kind == WmKeyUp || kind == WmSysKeyUp;
            uint key = (uint)Marshal.ReadInt32(data);
            bool isAlt = key == VkMenu || key == VkLMenu || key == VkRMenu;

            if (isDown && isAlt)
            {
                if (!altIsDown)
                {
                    altIsDown = true;
                    chorded = IsModifierDown(VkControl) || IsModifierDown(VkShift) ||
                        IsModifierDown(VkLWin) || IsModifierDown(VkRWin);
                    holdTriggered = false;
                    holdTimer = new Timer(OnHoldElapsed, null, HoldDelayMs, Timeout.Infinite);
                }
            }
            else if (isDown && altIsDown)
            {
                chorded = true;
                DisposeHoldTimer();
            }
            else if (isUp && isAlt && altIsDown)
            {
                DisposeHoldTimer();
                if (holdTriggered) Emit("release");
                altIsDown = false;
                chorded = false;
                holdTriggered = false;
            }
        }

        return CallNextHookEx(hook, code, message, data);
    }

    private static void OnHoldElapsed(object _)
    {
        if (!altIsDown || chorded) return;
        holdTriggered = true;
        Emit("press");
    }

    private static bool IsModifierDown(int key)
    {
        return (GetAsyncKeyState(key) & 0x8000) != 0;
    }

    private static void DisposeHoldTimer()
    {
        Timer timer = holdTimer;
        holdTimer = null;
        if (timer != null) timer.Dispose();
    }

    private static void Emit(string action)
    {
        Console.WriteLine("{\"type\":\"modifier-hold\",\"action\":\"" + action + "\",\"key\":\"alt\"}");
        Console.Out.Flush();
    }

    private delegate IntPtr LowLevelKeyboardProc(int code, IntPtr message, IntPtr data);

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int X; public int Y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG
    {
        public IntPtr hwnd;
        public uint message;
        public UIntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public POINT point;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public UIntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public UIntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct HARDWAREINPUT
    {
        public uint uMsg;
        public ushort wParamL;
        public ushort wParamH;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct InputUnion
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT
    {
        public uint type;
        public InputUnion u;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct BITMAPINFOHEADER
    {
        public uint biSize;
        public int biWidth;
        public int biHeight;
        public ushort biPlanes;
        public ushort biBitCount;
        public uint biCompression;
        public uint biSizeImage;
        public int biXPelsPerMeter;
        public int biYPelsPerMeter;
        public uint biClrUsed;
        public uint biClrImportant;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct BITMAPINFO
    {
        public BITMAPINFOHEADER bmiHeader;
        public uint bmiColors;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetWindowsHookEx(int hookId, LowLevelKeyboardProc callback, IntPtr module, uint threadId);

    [DllImport("user32.dll")]
    private static extern bool UnhookWindowsHookEx(IntPtr hookHandle);

    [DllImport("user32.dll")]
    private static extern IntPtr CallNextHookEx(IntPtr hookHandle, int code, IntPtr message, IntPtr data);

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int virtualKey);

    [DllImport("user32.dll")]
    private static extern int GetMessage(out MSG message, IntPtr window, uint min, uint max);

    [DllImport("user32.dll")]
    private static extern bool TranslateMessage(ref MSG message);

    [DllImport("user32.dll")]
    private static extern IntPtr DispatchMessage(ref MSG message);

    [DllImport("user32.dll")]
    private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr dpiContext);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    private static extern bool SetCursorPos(int x, int y);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    private static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);

    [DllImport("user32.dll")]
    private static extern IntPtr WindowFromPoint(POINT point);

    [DllImport("user32.dll")]
    private static extern IntPtr GetAncestor(IntPtr hwnd, uint gaFlags);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern IntPtr GetDC(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateCompatibleDC(IntPtr hdc);

    [DllImport("gdi32.dll")]
    private static extern bool DeleteDC(IntPtr hdc);

    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateCompatibleBitmap(IntPtr hdc, int nWidth, int nHeight);

    [DllImport("gdi32.dll")]
    private static extern IntPtr SelectObject(IntPtr hdc, IntPtr hgdiobj);

    [DllImport("gdi32.dll")]
    private static extern bool DeleteObject(IntPtr hObject);

    [DllImport("gdi32.dll")]
    private static extern bool BitBlt(
        IntPtr hdcDest,
        int nXDest,
        int nYDest,
        int nWidth,
        int nHeight,
        IntPtr hdcSrc,
        int nXSrc,
        int nYSrc,
        uint dwRop);

    [DllImport("gdi32.dll")]
    private static extern int GetDIBits(
        IntPtr hdc,
        IntPtr hbmp,
        uint uStartScan,
        uint cScanLines,
        [Out] byte[] lpvBits,
        ref BITMAPINFO lpbi,
        uint uUsage);

    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr GetModuleHandle(string moduleName);
}
