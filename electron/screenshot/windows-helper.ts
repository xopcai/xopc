import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { RgbaFrame } from './stitch.js';
import type { ScreenshotOcrBlock, ScreenshotOcrResponse, ScreenshotRect, SnapWindowRect } from './types.js';

const execFileAsync = promisify(execFile);

function powershellPath(): string {
  return join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export interface WindowsDisplayMetric {
  bounds: ScreenshotRect;
  scaleFactor: number;
}

const WINDOWS_SNAP_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$excludePid = [int]$env:XOPC_EXCLUDE_PID
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public class XopcWinSnap {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr dpiContext);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

  public class WinItem {
    public string id;
    public uint pid;
    public string title;
    public int x;
    public int y;
    public int width;
    public int height;
    public int zOrder;
  }

  public static WinItem[] List(int excludePid) {
    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch {}
    var list = new List<WinItem>();
    int z = 0;
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd) || IsIconic(hWnd)) return true;
      int exStyle = GetWindowLong(hWnd, -20);
      if ((exStyle & 0x00000080) != 0 && (exStyle & 0x00040000) == 0) return true; // skip non-app tool windows/popups
      if ((exStyle & 0x08000000) != 0 && (exStyle & 0x00000020) != 0) return true; // transparent click-through overlay
      int cloaked = 0;
      if (DwmGetWindowAttribute(hWnd, 14, out cloaked, sizeof(int)) == 0 && cloaked != 0) return true;
      uint pid = 0;
      GetWindowThreadProcessId(hWnd, out pid);
      if (excludePid > 0 && pid == (uint)excludePid) return true;
      RECT rect;
      if (DwmGetWindowAttribute(hWnd, 9, out rect, Marshal.SizeOf(typeof(RECT))) != 0) {
        if (!GetWindowRect(hWnd, out rect)) return true;
      }
      int w = rect.Right - rect.Left;
      int h = rect.Bottom - rect.Top;
      if (w < 24 || h < 24) return true;
      var sb = new StringBuilder(256);
      GetWindowText(hWnd, sb, sb.Capacity);
      list.Add(new WinItem {
        id = hWnd.ToInt64().ToString(),
        pid = pid,
        title = sb.ToString(),
        x = rect.Left,
        y = rect.Top,
        width = w,
        height = h,
        zOrder = z++
      });
      return list.Count < 160;
    }, IntPtr.Zero);
    return list.ToArray();
  }
}
"@
$items = [XopcWinSnap]::List($excludePid)
ConvertTo-Json -Compress -InputObject @{ windows = @($items) }
`;

export function physicalToLogicalWindowsRect(
  phys: { x: number; y: number; width: number; height: number },
  displays: readonly WindowsDisplayMetric[],
): ScreenshotRect {
  const cx = phys.x + phys.width / 2;
  const cy = phys.y + phys.height / 2;
  let matched = displays[0];
  for (const d of displays) {
    const px = d.bounds.x * d.scaleFactor;
    const py = d.bounds.y * d.scaleFactor;
    const pw = d.bounds.width * d.scaleFactor;
    const ph = d.bounds.height * d.scaleFactor;
    if (cx >= px && cx <= px + pw && cy >= py && cy <= py + ph) {
      matched = d;
      break;
    }
  }
  const scale = matched?.scaleFactor && matched.scaleFactor > 0 ? matched.scaleFactor : 1;
  if (!matched || scale === 1) {
    return {
      x: Math.round(phys.x),
      y: Math.round(phys.y),
      width: Math.round(phys.width),
      height: Math.round(phys.height),
    };
  }
  const physOriginX = matched.bounds.x * scale;
  const physOriginY = matched.bounds.y * scale;
  return {
    x: Math.round(matched.bounds.x + (phys.x - physOriginX) / scale),
    y: Math.round(matched.bounds.y + (phys.y - physOriginY) / scale),
    width: Math.max(1, Math.round(phys.width / scale)),
    height: Math.max(1, Math.round(phys.height / scale)),
  };
}

export async function queryWindowsSnapList(
  excludePid: number,
  displays: readonly WindowsDisplayMetric[],
  signal?: AbortSignal,
): Promise<SnapWindowRect[]> {
  try {
    const { stdout } = await execFileAsync(
      powershellPath(),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShell(WINDOWS_SNAP_SCRIPT)],
      {
        windowsHide: true,
        timeout: 2_500,
        maxBuffer: 512 * 1024,
        signal,
        env: { ...process.env, XOPC_EXCLUDE_PID: String(excludePid) },
      },
    );
    const parsed = JSON.parse(stdout.trim()) as {
      windows?:
        | Array<{
            id: string;
            pid: number;
            title: string;
            x: number;
            y: number;
            width: number;
            height: number;
            zOrder: number;
          }>
        | {
            id: string;
            pid: number;
            title: string;
            x: number;
            y: number;
            width: number;
            height: number;
            zOrder: number;
          };
    };
    const rawList = Array.isArray(parsed.windows)
      ? parsed.windows
      : parsed.windows
        ? [parsed.windows]
        : [];
    return rawList.map((w) => {
      const rect = physicalToLogicalWindowsRect(w, displays);
      return {
        id: String(w.id),
        title: w.title ?? '',
        appName: '',
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        zOrder: w.zOrder,
      };
    });
  } catch {
    return [];
  }
}

const WINDOWS_OCR_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$imagePath = $env:XOPC_OCR_IMAGE_PATH
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]
function AwaitOp($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}
[Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine, Windows.Foundation.UniversalApiContract, ContentType = WindowsRuntime] | Out-Null

$file = AwaitOp ([Windows.Storage.StorageFile]::GetFileFromPathAsync($imagePath)) ([Windows.Storage.StorageFile])
$stream = AwaitOp ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = AwaitOp ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = AwaitOp ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])

$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) {
  $langs = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
  if ($langs.Count -gt 0) {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($langs[0])
  }
}
if ($null -eq $engine) {
  ConvertTo-Json -Compress @{ ok = $false; error = 'No Windows OCR language pack installed' }
  exit 0
}
$result = AwaitOp ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$w = [Math]::Max(1.0, [double]$bitmap.PixelWidth)
$h = [Math]::Max(1.0, [double]$bitmap.PixelHeight)
$blocks = @()
foreach ($line in $result.Lines) {
  $minX = $w; $minY = $h; $maxX = 0.0; $maxY = 0.0
  foreach ($word in $line.Words) {
    $r = $word.BoundingRect
    if ($r.X -lt $minX) { $minX = $r.X }
    if ($r.Y -lt $minY) { $minY = $r.Y }
    if (($r.X + $r.Width) -gt $maxX) { $maxX = $r.X + $r.Width }
    if (($r.Y + $r.Height) -gt $maxY) { $maxY = $r.Y + $r.Height }
  }
  $blocks += @{
    text = $line.Text
    x = $minX / $w
    y = $minY / $h
    width = [Math]::Max(0.0, ($maxX - $minX) / $w)
    height = [Math]::Max(0.0, ($maxY - $minY) / $h)
  }
}
$stream.Dispose()
ConvertTo-Json -Compress -Depth 5 @{
  ok = $true
  text = ($blocks | ForEach-Object { $_.text }) -join "\`n"
  blocks = $blocks
}
`;

export async function runWindowsNativeOcr(
  imagePath: string,
  signal?: AbortSignal,
): Promise<ScreenshotOcrResponse | null> {
  try {
    const { stdout } = await execFileAsync(
      powershellPath(),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShell(WINDOWS_OCR_SCRIPT)],
      {
        windowsHide: true,
        timeout: 10_000,
        maxBuffer: 2 * 1024 * 1024,
        signal,
        env: { ...process.env, XOPC_OCR_IMAGE_PATH: imagePath },
      },
    );
    const parsed = JSON.parse(stdout.trim()) as {
      ok?: boolean;
      text?: string;
      blocks?: ScreenshotOcrBlock[] | ScreenshotOcrBlock;
      error?: string;
    };
    if (!parsed.ok) return null;
    const blocks = Array.isArray(parsed.blocks)
      ? parsed.blocks
      : parsed.blocks
        ? [parsed.blocks]
        : undefined;
    return {
      ok: true,
      text: parsed.text ?? '',
      blocks,
      engine: 'winrt',
    };
  } catch {
    return null;
  }
}

const FRAME_MAGIC = Buffer.from([0x58, 0x4f, 0x50, 0x43]); // "XOPC"
const FRAME_HEADER_BYTES = 9;
const MAX_FRAME_PAYLOAD_BYTES = 128 * 1024 * 1024;

export interface ScrollSessionFrame {
  ok: boolean;
  payload: Buffer;
}

/**
 * Converts a top-down 32-bit GDI BGRA bitmap into RGBA with opaque alpha.
 * Win32 BitBlt/GetDIBits leaves the unused alpha byte as 0 for BI_RGB bitmaps.
 */
export function gdiBgraToRgba(bgra: Uint8Array): Uint8Array {
  const out = new Uint8Array(bgra.byteLength);
  for (let i = 0; i + 3 < bgra.byteLength; i += 4) {
    out[i] = bgra[i + 2]!;
    out[i + 1] = bgra[i + 1]!;
    out[i + 2] = bgra[i]!;
    out[i + 3] = 255;
  }
  return out;
}

/**
 * Incremental decoder for `[XOPC][status:1][length:4 LE][payload:length]` binary frames.
 */
export class ScrollSessionFrameDecoder {
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): ScrollSessionFrame[] {
    if (chunk.byteLength === 0) return [];
    this.buffer = this.buffer.byteLength === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const frames: ScrollSessionFrame[] = [];

    while (this.buffer.byteLength >= FRAME_MAGIC.byteLength) {
      const magicIdx = this.buffer.indexOf(FRAME_MAGIC);
      if (magicIdx < 0) {
        // Keep trailing bytes that could be the start of the 4-byte magic across chunk boundaries.
        const keep = Math.min(FRAME_MAGIC.byteLength - 1, this.buffer.byteLength);
        this.buffer = this.buffer.subarray(this.buffer.byteLength - keep);
        break;
      }
      if (magicIdx > 0) {
        this.buffer = this.buffer.subarray(magicIdx);
      }
      if (this.buffer.byteLength < FRAME_HEADER_BYTES) {
        break;
      }
      const status = this.buffer[4]!;
      const payloadLen = this.buffer.readUInt32LE(5);
      if (payloadLen > MAX_FRAME_PAYLOAD_BYTES) {
        // Corrupted frame header; resync after the matched magic.
        this.buffer = this.buffer.subarray(FRAME_MAGIC.byteLength);
        continue;
      }
      const frameEnd = FRAME_HEADER_BYTES + payloadLen;
      if (this.buffer.byteLength < frameEnd) {
        break;
      }
      const payload = Buffer.from(this.buffer.subarray(FRAME_HEADER_BYTES, frameEnd));
      this.buffer = this.buffer.subarray(frameEnd);
      frames.push({ ok: status === 1, payload });
    }

    return frames;
  }
}

const WINDOWS_SCROLL_SESSION_PS_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;

public static class XopcWinScrollSession
{
  private const uint InputMouse = 0;
  private const uint MouseEventfWheel = 0x0800;
  private const uint GaRoot = 2;
  private const uint SrcCopy = 0x00CC0020;
  private const uint BiRgb = 0;
  private const uint DibRgbColors = 0;
  private static readonly byte[] FrameMagic = new byte[] { 0x58, 0x4F, 0x50, 0x43 };
  private static byte[] captureBuffer = new byte[0];

  [StructLayout(LayoutKind.Sequential)]
  private struct POINT { public int X; public int Y; }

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

  [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr dpiContext);
  [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll")] private static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr hwnd, uint gaFlags);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);
  [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr hdc);
  [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr hdc);
  [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleBitmap(IntPtr hdc, int nWidth, int nHeight);
  [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr hdc, IntPtr hgdiobj);
  [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr hObject);
  [DllImport("gdi32.dll")] private static extern bool BitBlt(IntPtr hdcDest, int nXDest, int nYDest, int nWidth, int nHeight, IntPtr hdcSrc, int nXSrc, int nYSrc, uint dwRop);
  [DllImport("gdi32.dll")] private static extern int GetDIBits(IntPtr hdc, IntPtr hbmp, uint uStartScan, uint cScanLines, [Out] byte[] lpvBits, ref BITMAPINFO lpbi, uint uUsage);

  private static void EnableDpiAwareness()
  {
    try { if (SetThreadDpiAwarenessContext(new IntPtr(-4)) != IntPtr.Zero) return; } catch { }
    try { if (SetThreadDpiAwarenessContext(new IntPtr(-3)) != IntPtr.Zero) return; } catch { }
    try { SetProcessDPIAware(); } catch { }
  }

  private static bool SendMouseWheel(int delta)
  {
    INPUT[] inputs = new INPUT[1];
    inputs[0].type = InputMouse;
    inputs[0].u.mi.mouseData = unchecked((uint)delta);
    inputs[0].u.mi.dwFlags = MouseEventfWheel;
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
      if (!BitBlt(hdcMem, 0, 0, width, height, hdcScreen, x, y, SrcCopy)) return -1;
      if (captureBuffer.Length < totalBytes) captureBuffer = new byte[totalBytes];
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
    if (payload != null && length > 0) output.Write(payload, 0, length);
    output.Flush();
  }

  public static void Run()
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
      if (cmd == "QUIT") { WriteFrame(output, 1, null, 0); break; }
      if (cmd == "PING") { WriteFrame(output, 1, null, 0); continue; }
      if (cmd == "MOVE" && parts.Length >= 3)
      {
        int x; int y;
        bool ok = int.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out x)
          && int.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out y)
          && SetCursorPos(x, y);
        WriteFrame(output, ok ? (byte)1 : (byte)0, null, 0);
        continue;
      }
      if (cmd == "FOCUS" && parts.Length >= 4)
      {
        int x; int y; uint excludePid;
        bool ok = int.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out x)
          && int.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out y)
          && uint.TryParse(parts[3], NumberStyles.Integer, CultureInfo.InvariantCulture, out excludePid)
          && FocusWindowAt(x, y, excludePid);
        WriteFrame(output, ok ? (byte)1 : (byte)0, null, 0);
        continue;
      }
      if (cmd == "WHEEL" && parts.Length >= 5)
      {
        int x; int y; int delta; int moveCursor;
        bool parsed = int.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out x)
          && int.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out y)
          && int.TryParse(parts[3], NumberStyles.Integer, CultureInfo.InvariantCulture, out delta)
          && int.TryParse(parts[4], NumberStyles.Integer, CultureInfo.InvariantCulture, out moveCursor);
        if (!parsed) { WriteFrame(output, 0, null, 0); continue; }
        if (moveCursor != 0) SetCursorPos(x, y);
        bool ok = SendMouseWheel(delta);
        WriteFrame(output, ok ? (byte)1 : (byte)0, null, 0);
        continue;
      }
      if (cmd == "CAPTURE" && parts.Length >= 5)
      {
        int x; int y; int w; int h;
        bool parsed = int.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out x)
          && int.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out y)
          && int.TryParse(parts[3], NumberStyles.Integer, CultureInfo.InvariantCulture, out w)
          && int.TryParse(parts[4], NumberStyles.Integer, CultureInfo.InvariantCulture, out h);
        if (!parsed) { WriteFrame(output, 0, null, 0); continue; }
        int bytes = CaptureRegionBgra(x, y, w, h);
        if (bytes > 0) WriteFrame(output, 1, captureBuffer, bytes);
        else WriteFrame(output, 0, null, 0);
        continue;
      }
      WriteFrame(output, 0, null, 0);
    }
  }
}
'@
[XopcWinScrollSession]::Run()
`;

interface PendingScrollRequest {
  resolve: (frame: ScrollSessionFrame) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanupAbort?: () => void;
}

export interface WindowsScrollSessionOptions {
  /** Compiled `voice-hotkey-helper.exe` path when available; falls back to a persistent PowerShell worker if omitted. */
  helperPath?: string | null;
  spawnProcess?: (command: string, args: string[]) => ChildProcessWithoutNullStreams;
}

/**
 * Persistent Windows native helper session for low-latency GDI region capture and SendInput wheel scrolling.
 * Avoids spawning PowerShell/csc.exe or tearing down DXGI/WGC capturers on every scroll tick.
 */
export class WindowsScrollSession {
  private child: ChildProcessWithoutNullStreams | null = null;
  private readonly decoder = new ScrollSessionFrameDecoder();
  private readonly pending: PendingScrollRequest[] = [];
  private closed = false;
  private ready = false;
  private readonly usingNativeExe: boolean;

  constructor(private readonly options: WindowsScrollSessionOptions = {}) {
    this.usingNativeExe = Boolean(options.helperPath);
  }

  get isReady(): boolean {
    return this.ready && !this.closed && Boolean(this.child && !this.child.killed);
  }

  async start(signal?: AbortSignal): Promise<boolean> {
    if (this.closed) return false;
    if (this.isReady) return true;

    const command = this.options.helperPath ?? powershellPath();
    const args = this.options.helperPath
      ? ['--scroll-session']
      : [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-EncodedCommand',
          encodePowerShell(WINDOWS_SCROLL_SESSION_PS_SCRIPT),
        ];

    const launcher =
      this.options.spawnProcess ??
      ((cmd: string, cmdArgs: string[]) =>
        spawn(cmd, cmdArgs, {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        }));

    try {
      const child = launcher(command, args);
      this.child = child;
      child.stdout.on('data', (chunk: Buffer) => {
        const frames = this.decoder.push(chunk);
        for (const frame of frames) {
          const next = this.pending.shift();
          if (next) {
            clearTimeout(next.timer);
            next.cleanupAbort?.();
            next.resolve(frame);
          }
        }
      });
      const failAll = (reason: string) => {
        if (this.child === child) {
          this.child = null;
          this.ready = false;
        }
        while (this.pending.length > 0) {
          const item = this.pending.shift()!;
          clearTimeout(item.timer);
          item.cleanupAbort?.();
          item.reject(new Error(reason));
        }
      };
      child.once('exit', () => failAll('Windows scroll session exited'));
      child.once('error', (err) => failAll(`Windows scroll session error: ${err.message}`));
      child.stderr.resume();

      const startupTimeoutMs = this.usingNativeExe ? 2_000 : 10_000;
      const ping = await this.sendCommand('PING', startupTimeoutMs, signal);
      this.ready = ping.ok;
      if (!this.ready) {
        this.close();
      }
      return this.ready;
    } catch {
      this.close();
      return false;
    }
  }

  private sendCommand(
    line: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<ScrollSessionFrame> {
    if (this.closed || !this.child || this.child.killed || !this.child.stdin.writable) {
      return Promise.reject(new Error('Windows scroll session is not running'));
    }
    if (signal?.aborted) {
      return Promise.reject(new Error('Aborted'));
    }
    const child = this.child;
    return new Promise<ScrollSessionFrame>((resolve, reject) => {
      const entry: PendingScrollRequest = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const idx = this.pending.indexOf(entry);
          if (idx >= 0) this.pending.splice(idx, 1);
          entry.cleanupAbort?.();
          reject(new Error(`Windows scroll session command timed out: ${line.split(' ')[0]}`));
        }, timeoutMs),
      };
      entry.timer.unref();

      if (signal) {
        const onAbort = () => {
          const idx = this.pending.indexOf(entry);
          if (idx >= 0) this.pending.splice(idx, 1);
          clearTimeout(entry.timer);
          reject(new Error('Aborted'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        entry.cleanupAbort = () => signal.removeEventListener('abort', onAbort);
      }

      this.pending.push(entry);
      child.stdin.write(`${line}\n`, (err) => {
        if (err) {
          const idx = this.pending.indexOf(entry);
          if (idx >= 0) this.pending.splice(idx, 1);
          clearTimeout(entry.timer);
          entry.cleanupAbort?.();
          reject(err);
        }
      });
    });
  }

  async moveCursor(physX: number, physY: number, signal?: AbortSignal): Promise<boolean> {
    if (!this.isReady) return false;
    try {
      const res = await this.sendCommand(`MOVE ${Math.round(physX)} ${Math.round(physY)}`, 1_000, signal);
      return res.ok;
    } catch {
      return false;
    }
  }

  async focusWindowAt(physX: number, physY: number, excludePid: number, signal?: AbortSignal): Promise<boolean> {
    if (!this.isReady) return false;
    try {
      const res = await this.sendCommand(
        `FOCUS ${Math.round(physX)} ${Math.round(physY)} ${Math.max(0, Math.round(excludePid))}`,
        1_000,
        signal,
      );
      return res.ok;
    } catch {
      return false;
    }
  }

  async wheel(
    physX: number,
    physY: number,
    delta = -240,
    moveCursor = true,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (!this.isReady) return false;
    try {
      const res = await this.sendCommand(
        `WHEEL ${Math.round(physX)} ${Math.round(physY)} ${Math.round(delta)} ${moveCursor ? 1 : 0}`,
        1_000,
        signal,
      );
      return res.ok;
    } catch {
      return false;
    }
  }

  async captureRegion(physRect: ScreenshotRect, signal?: AbortSignal): Promise<RgbaFrame | null> {
    if (!this.isReady) return null;
    const x = Math.round(physRect.x);
    const y = Math.round(physRect.y);
    const width = Math.max(16, Math.round(physRect.width));
    const height = Math.max(32, Math.round(physRect.height));
    const expectedBytes = width * height * 4;
    try {
      const res = await this.sendCommand(`CAPTURE ${x} ${y} ${width} ${height}`, 1_500, signal);
      if (!res.ok || res.payload.byteLength !== expectedBytes) return null;
      return {
        width,
        height,
        data: gdiBgraToRgba(res.payload),
      };
    } catch {
      return null;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.ready = false;
    const child = this.child;
    this.child = null;

    while (this.pending.length > 0) {
      const item = this.pending.shift()!;
      clearTimeout(item.timer);
      item.cleanupAbort?.();
      item.reject(new Error('Windows scroll session closed'));
    }

    if (child && !child.killed) {
      try {
        if (child.stdin.writable) {
          child.stdin.end('QUIT\n');
        }
      } catch {
        /* ignore */
      }
      const killTimer = setTimeout(() => {
        if (!child.killed) {
          try {
            child.kill();
          } catch {
            /* ignore */
          }
        }
      }, 250);
      killTimer.unref();
    }
  }
}

const WINDOWS_SCROLL_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class XopcWinScroll {
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr dpiContext);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);
  public static void Wheel(int x, int y, int delta) {
    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch {}
    SetCursorPos(x, y);
    mouse_event(0x0800, 0, 0, delta, UIntPtr.Zero);
  }
}
"@
[XopcWinScroll]::Wheel([int]$env:XOPC_SCROLL_X, [int]$env:XOPC_SCROLL_Y, [int]$env:XOPC_SCROLL_DELTA)
`;

export async function sendWindowsWheelScroll(
  physX: number,
  physY: number,
  delta = -240,
  signal?: AbortSignal,
  helperPath?: string | null,
): Promise<boolean> {
  if (helperPath) {
    try {
      const { stdout } = await execFileAsync(
        helperPath,
        ['--scroll', String(Math.round(physX)), String(Math.round(physY)), String(Math.round(delta))],
        { windowsHide: true, timeout: 1_500, signal },
      );
      const parsed = JSON.parse(stdout.trim()) as { ok?: boolean };
      return parsed.ok === true;
    } catch {
      /* fall back to PowerShell below */
    }
  }
  try {
    await execFileAsync(
      powershellPath(),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShell(WINDOWS_SCROLL_SCRIPT)],
      {
        windowsHide: true,
        timeout: 5_000,
        signal,
        env: {
          ...process.env,
          XOPC_SCROLL_X: String(Math.round(physX)),
          XOPC_SCROLL_Y: String(Math.round(physY)),
          XOPC_SCROLL_DELTA: String(Math.round(delta)),
        },
      },
    );
    return true;
  } catch {
    return false;
  }
}
