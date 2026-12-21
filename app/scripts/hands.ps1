# ULTRON hands: lets Ultron see the screen and use the mouse and keyboard on Windows.
# Started by Ultron's core; reads one JSON request per line on stdin and answers on stdout.
# Keep this file ASCII-only Windows PowerShell 5.1. The C# below is compiled by Add-Type: C# 5 only
# (no $"", ?., => members, out var or tuples).
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$source = @'
// ULTRON_HANDS_CS_BEGIN
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

public static class UltronHands
{
    [StructLayout(LayoutKind.Sequential)]
    struct POINT { public int X; public int Y; }

    [StructLayout(LayoutKind.Sequential)]
    struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    struct WINDOWPLACEMENT
    {
        public int length;
        public int flags;
        public int showCmd;
        public POINT minPosition;
        public POINT maxPosition;
        public RECT normalPosition;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

    [StructLayout(LayoutKind.Sequential)]
    struct HARDWAREINPUT { public uint uMsg; public ushort wParamL; public ushort wParamH; }

    [StructLayout(LayoutKind.Explicit)]
    struct INPUTUNION
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct INPUT { public uint type; public INPUTUNION u; }

    delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);

    const uint INPUT_MOUSE = 0;
    const uint INPUT_KEYBOARD = 1;
    const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    const uint MOUSEEVENTF_LEFTUP = 0x0004;
    const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
    const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
    const uint MOUSEEVENTF_WHEEL = 0x0800;
    const uint MOUSEEVENTF_HWHEEL = 0x1000;
    const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
    const uint KEYEVENTF_KEYUP = 0x0002;
    const uint KEYEVENTF_UNICODE = 0x0004;
    const int CORNER = 2;
    const int GWL_STYLE = -16;
    const int GWL_EXSTYLE = -20;
    const int WS_CAPTION = 0x00C00000;
    const int WS_BORDER = 0x00800000;
    const int WS_DLGFRAME = 0x00400000;
    const int WS_THICKFRAME = 0x00040000;
    const int WS_MINIMIZEBOX = 0x00020000;
    const int WS_MAXIMIZEBOX = 0x00010000;
    const int WS_SYSMENU = 0x00080000;
    const int WS_MAXIMIZE = 0x01000000;
    const int WS_VISIBLE = 0x10000000;
    const int WS_POPUP = unchecked((int)0x80000000);
    const int WS_EX_TOPMOST = 0x00000008;
    const int WS_EX_TOOLWINDOW = 0x00000080;
    const int WS_EX_WINDOWEDGE = 0x00000100;
    const int WS_EX_CLIENTEDGE = 0x00000200;
    const int WS_EX_STATICEDGE = 0x00020000;
    const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
    const int DWMWA_BORDER_COLOR = 34;
    const int DWMWCP_DEFAULT = 0;
    const int DWMWA_COLOR_DEFAULT = unchecked((int)0xFFFFFFFF);
    const int DWMWA_COLOR_NONE = unchecked((int)0xFFFFFFFE);
    const uint SWP_NOSIZE = 0x0001;
    const uint SWP_NOMOVE = 0x0002;
    const uint SWP_NOZORDER = 0x0004;
    const uint SWP_NOACTIVATE = 0x0010;
    const uint SWP_FRAMECHANGED = 0x0020;
    const uint SWP_SHOWWINDOW = 0x0040;
    const int SW_SHOWNORMAL = 1;
    const int SW_SHOWMAXIMIZED = 3;
    const int SW_RESTORE = 9;
    const int SW_SHOW = 5;
    static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
    static readonly IntPtr HWND_NOTOPMOST = new IntPtr(-2);

    [DllImport("user32.dll", SetLastError = true)]
    static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    [DllImport("user32.dll")]
    static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")]
    static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")]
    static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")]
    static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")]
    static extern bool BringWindowToTop(IntPtr h);
    [DllImport("user32.dll")]
    static extern bool ShowWindowAsync(IntPtr h, int cmd);
    [DllImport("user32.dll")]
    static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")]
    static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")]
    static extern bool IsHungAppWindow(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowTextLength(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr h, StringBuilder text, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetClassName(IntPtr h, StringBuilder name, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowLong(IntPtr h, int index);
    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")]
    static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")]
    static extern bool GetClientRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")]
    static extern bool ClientToScreen(IntPtr h, ref POINT p);
    [DllImport("user32.dll")]
    static extern bool EnumWindows(EnumProc callback, IntPtr lParam);
    [DllImport("user32.dll")]
    static extern bool EnumChildWindows(IntPtr parent, EnumProc callback, IntPtr lParam);
    [DllImport("user32.dll")]
    static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach);
    [DllImport("user32.dll")]
    static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("kernel32.dll")]
    static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll")]
    static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder name, ref int size);
    [DllImport("dwmapi.dll")]
    static extern int DwmGetWindowAttribute(IntPtr h, int attribute, out RECT value, int size);
    [DllImport("dwmapi.dll")]
    static extern int DwmGetWindowAttribute(IntPtr h, int attribute, out int value, int size);
    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr h, int attribute, ref int value, int size);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongW")]
    static extern int SetWindowLong(IntPtr h, int index, int value);
    [DllImport("user32.dll")]
    static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")]
    static extern bool GetWindowPlacement(IntPtr h, ref WINDOWPLACEMENT placement);
    [DllImport("user32.dll")]
    static extern bool SetWindowPlacement(IntPtr h, ref WINDOWPLACEMENT placement);
    [DllImport("user32.dll")]
    static extern bool IsZoomed(IntPtr h);
    [DllImport("gdi32.dll")]
    static extern IntPtr CreateRoundRectRgn(int left, int top, int right, int bottom, int width, int height);
    [DllImport("gdi32.dll")]
    static extern IntPtr CreateRectRgn(int left, int top, int right, int bottom);
    [DllImport("gdi32.dll")]
    static extern int CombineRgn(IntPtr dest, IntPtr src1, IntPtr src2, int mode);
    [DllImport("gdi32.dll")]
    static extern bool DeleteObject(IntPtr obj);
    [DllImport("user32.dll")]
    static extern int SetWindowRgn(IntPtr h, IntPtr region, bool redraw);

    public static void Init()
    {
        try
        {
            if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware();
        }
        catch (EntryPointNotFoundException)
        {
            SetProcessDPIAware();
        }
    }

    // primary left, top, width, height, then the whole virtual desktop
    public static int[] Screen()
    {
        return new int[] { 0, 0, GetSystemMetrics(0), GetSystemMetrics(1), GetSystemMetrics(76), GetSystemMetrics(77), GetSystemMetrics(78), GetSystemMetrics(79) };
    }

    // ---- Seeing the screen ----

    // Saves the screen area as PNG or JPEG at outW x outH and returns a 32x18 grayscale
    // thumbnail (base64), so Ultron can tell cheaply whether anything changed.
    public static string Capture(string path, int left, int top, int width, int height, int outW, int outH, string format, int quality)
    {
        using (Bitmap bmp = Grab(left, top, width, height))
        {
            string thumb = Thumb(bmp);
            if (outW == width && outH == height)
            {
                Save(bmp, path, format, quality);
                return thumb;
            }
            using (Bitmap small = Resize(bmp, outW, outH))
            {
                Save(small, path, format, quality);
            }
            return thumb;
        }
    }

    static Bitmap Grab(int left, int top, int width, int height)
    {
        if (width < 1 || height < 1) throw new Exception("That screen area is empty.");
        Bitmap bmp = new Bitmap(width, height, PixelFormat.Format24bppRgb);
        try
        {
            using (Graphics g = Graphics.FromImage(bmp))
            {
                g.CopyFromScreen(left, top, 0, 0, new Size(width, height), CopyPixelOperation.SourceCopy);
            }
            return bmp;
        }
        catch (System.ComponentModel.Win32Exception)
        {
            bmp.Dispose();
            // CopyFromScreen fails while the PC is locked or a secure prompt (UAC) is up
            throw new Exception("Can't see the screen right now: the PC may be locked or showing a security prompt.");
        }
        catch
        {
            bmp.Dispose();
            throw;
        }
    }

    static Bitmap Resize(Image src, int w, int h)
    {
        Bitmap dst = new Bitmap(w, h, PixelFormat.Format24bppRgb);
        using (Graphics g = Graphics.FromImage(dst))
        using (ImageAttributes edges = new ImageAttributes())
        {
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.SmoothingMode = SmoothingMode.HighQuality;
            edges.SetWrapMode(WrapMode.TileFlipXY); // no dark fringe along the edges
            g.DrawImage(src, new Rectangle(0, 0, w, h), 0, 0, src.Width, src.Height, GraphicsUnit.Pixel, edges);
        }
        return dst;
    }

    static ImageCodecInfo jpegCodec;

    static void Save(Bitmap bmp, string path, string format, int quality)
    {
        if (format != "jpeg" && format != "jpg")
        {
            bmp.Save(path, ImageFormat.Png);
            return;
        }
        if (jpegCodec == null)
        {
            foreach (ImageCodecInfo c in ImageCodecInfo.GetImageEncoders())
            {
                if (c.MimeType == "image/jpeg") jpegCodec = c;
            }
        }
        using (EncoderParameters ps = new EncoderParameters(1))
        {
            ps.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)Math.Max(1, Math.Min(100, quality)));
            bmp.Save(path, jpegCodec, ps);
        }
    }

    // Average brightness of a 32 x 18 grid of cells (every other pixel on big screens).
    static string Thumb(Bitmap src)
    {
        int w = src.Width, h = src.Height;
        int step = (long)w * h > 2500000 ? 2 : 1;
        long[] sum = new long[32 * 18];
        int[] count = new int[32 * 18];
        int[] col = new int[w];
        for (int x = 0; x < w; x++) col[x] = x * 32 / w;
        BitmapData d = src.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
        try
        {
            byte[] row = new byte[w * 3];
            for (int y = 0; y < h; y += step)
            {
                Marshal.Copy(new IntPtr(d.Scan0.ToInt64() + (long)y * d.Stride), row, 0, row.Length);
                int cellRow = (y * 18 / h) * 32;
                for (int x = 0; x < w; x += step)
                {
                    int i = x * 3;
                    int cell = cellRow + col[x];
                    sum[cell] += row[i + 2] * 299 + row[i + 1] * 587 + row[i] * 114;
                    count[cell]++;
                }
            }
        }
        finally
        {
            src.UnlockBits(d);
        }
        byte[] gray = new byte[32 * 18];
        for (int c = 0; c < gray.Length; c++) gray[c] = count[c] == 0 ? (byte)0 : (byte)(sum[c] / (count[c] * 1000L));
        return Convert.ToBase64String(gray);
    }

    // A grayscale copy of a screen area (or an image file) for Windows OCR, enlarged by
    // scale (0 = automatic) because OCR reads small screen text better when it is bigger.
    public static UltronGrab GrabArea(int left, int top, int width, int height, double scale, int maxDim)
    {
        int[] a = Area(left, top, width, height);
        using (Bitmap bmp = Grab(a[0], a[1], a[2], a[3]))
        {
            return Gray(bmp, scale, maxDim, a[0], a[1]);
        }
    }

    public static UltronGrab GrabFile(string path, double scale, int maxDim)
    {
        using (Bitmap bmp = new Bitmap(path))
        {
            return Gray(bmp, scale, maxDim, 0, 0);
        }
    }

    // The ULTRON strip window has the exact title ULTRON. Looking at the screen must skip it,
    // or the strip itself becomes the "window in front" and hides what sir is working on.
    public static bool IsUltronStrip(IntPtr h)
    {
        if (h == IntPtr.Zero) return false;
        string t = Title(h).Trim();
        return string.Equals(t, "ULTRON", StringComparison.OrdinalIgnoreCase);
    }

    // An open context menu: a visible popup window of class #32768, above the app it belongs to.
    public static IntPtr PopupMenu()
    {
        IntPtr found = IntPtr.Zero;
        EnumWindows(delegate(IntPtr h, IntPtr unused)
        {
            if (!IsWindowVisible(h) || Cloaked(h)) return true;
            if (ClassOf(h) != "#32768") return true;
            RECT r = Bounds(h);
            if (r.Right - r.Left > 1 && r.Bottom - r.Top > 1) { found = h; return false; }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    // The window sir is working in: an open context menu first, else the foreground window,
    // skipping ULTRON's own strip (then the topmost normal window below it, in Z order).
    public static IntPtr WorkForeground()
    {
        IntPtr menu = PopupMenu();
        if (menu != IntPtr.Zero) return menu;
        IntPtr fg = GetForegroundWindow();
        if (fg != IntPtr.Zero && !IsUltronStrip(fg)) return fg;
        IntPtr best = IntPtr.Zero;
        EnumWindows(delegate(IntPtr h, IntPtr unused)
        {
            if (!IsWindowVisible(h) || IsIconic(h) || Cloaked(h)) return true;
            if (IsUltronStrip(h)) return true;
            if ((GetWindowLong(h, GWL_EXSTYLE) & WS_EX_TOOLWINDOW) != 0) return true;
            string cls = ClassOf(h);
            if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd" || cls == "Windows.UI.Core.CoreWindow") return true;
            if (Title(h).Trim().Length == 0) return true;
            RECT r = Bounds(h);
            if (r.Right - r.Left <= 1 || r.Bottom - r.Top <= 1) return true;
            best = h;
            return false;
        }, IntPtr.Zero);
        return best;
    }

    // The given rectangle on the desktop, or the window in front, or the primary screen.
    static int[] Area(int left, int top, int width, int height)
    {
        int vl = GetSystemMetrics(76), vt = GetSystemMetrics(77);
        int vr = vl + GetSystemMetrics(78), vb = vt + GetSystemMetrics(79);
        int l = left, t = top, r = left + width, b = top + height;
        if (width > 0 && height > 0)
        {
            // a tiny region asked for on purpose: grow it a little instead of reading the whole screen
            if (r - l < 8) { l = Math.Min(l, vr - 8); r = l + 8; }
            if (b - t < 8) { t = Math.Min(t, vb - 8); b = t + 8; }
        }
        else
        {
            IntPtr fg = WorkForeground();
            RECT w = new RECT();
            if (fg != IntPtr.Zero && !IsIconic(fg)) w = Bounds(fg);
            l = w.Left; t = w.Top; r = w.Right; b = w.Bottom;
        }
        l = Math.Max(l, vl); t = Math.Max(t, vt); r = Math.Min(r, vr); b = Math.Min(b, vb);
        if (r - l < 8 || b - t < 8) return new int[] { 0, 0, GetSystemMetrics(0), GetSystemMetrics(1) };
        return new int[] { l, t, r - l, b - t };
    }

    static UltronGrab Gray(Bitmap src, double scale, int maxDim, int left, int top)
    {
        double s = scale > 0 ? scale : ((long)src.Width * src.Height <= 2400000 ? 2.0 : 1.0);
        if (maxDim > 0) s = Math.Min(s, Math.Min((double)maxDim / src.Width, (double)maxDim / src.Height));
        int w = Math.Max(1, (int)Math.Round(src.Width * s));
        int h = Math.Max(1, (int)Math.Round(src.Height * s));
        UltronGrab g = new UltronGrab();
        g.Left = left;
        g.Top = top;
        g.SourceWidth = src.Width;
        g.SourceHeight = src.Height;
        g.Width = w;
        g.Height = h;
        g.Scale = (double)w / src.Width;
        g.Pixels = new byte[w * h];
        using (Bitmap big = Resize(src, w, h))
        {
            BitmapData d = big.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
            try
            {
                byte[] row = new byte[w * 3];
                for (int y = 0; y < h; y++)
                {
                    Marshal.Copy(new IntPtr(d.Scan0.ToInt64() + (long)y * d.Stride), row, 0, row.Length);
                    int o = y * w;
                    for (int x = 0; x < w; x++)
                    {
                        int i = x * 3;
                        g.Pixels[o + x] = (byte)((row[i + 2] * 299 + row[i + 1] * 587 + row[i] * 114) / 1000);
                    }
                }
            }
            finally
            {
                big.UnlockBits(d);
            }
        }
        return g;
    }

    // ---- Windows ----

    static string Title(IntPtr h)
    {
        int n = GetWindowTextLength(h);
        if (n <= 0) return "";
        StringBuilder s = new StringBuilder(n + 2);
        GetWindowText(h, s, s.Capacity);
        return s.ToString();
    }

    static string ClassOf(IntPtr h)
    {
        StringBuilder s = new StringBuilder(256);
        GetClassName(h, s, s.Capacity);
        return s.ToString();
    }

    static string ProcessName(uint pid)
    {
        IntPtr p = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if (p == IntPtr.Zero) return "";
        try
        {
            StringBuilder s = new StringBuilder(1024);
            int size = s.Capacity;
            if (!QueryFullProcessImageName(p, 0, s, ref size)) return "";
            return Path.GetFileNameWithoutExtension(s.ToString());
        }
        finally
        {
            CloseHandle(p);
        }
    }

    // Store apps live inside an ApplicationFrameHost window: name the app, not the host.
    static uint AppPid(IntPtr h, uint pid)
    {
        uint found = pid;
        EnumChildWindows(h, delegate(IntPtr child, IntPtr unused)
        {
            uint cp;
            GetWindowThreadProcessId(child, out cp);
            if (cp != pid && cp != 0)
            {
                found = cp;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    // The visible frame (DWM), without the invisible resize borders.
    static RECT Bounds(IntPtr h)
    {
        RECT r;
        if (DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))) != 0) GetWindowRect(h, out r);
        return r;
    }

    public static int[] WindowRect(IntPtr h)
    {
        RECT r = Bounds(h);
        return new int[] { r.Left, r.Top, r.Right, r.Bottom };
    }

    static bool Cloaked(IntPtr h)
    {
        int v;
        return DwmGetWindowAttribute(h, 14, out v, 4) == 0 && v != 0;
    }

    // Windows sir could switch to: visible, titled, not cloaked (other desktops, suspended apps), not tool windows.
    static bool Listed(IntPtr h)
    {
        if (!IsWindowVisible(h) || GetWindowTextLength(h) <= 0 || Cloaked(h)) return false;
        if ((GetWindowLong(h, -20) & 0x80) != 0) return false; // WS_EX_TOOLWINDOW
        string cls = ClassOf(h);
        if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd") return false;
        RECT r = Bounds(h);
        return IsIconic(h) || (r.Right - r.Left > 1 && r.Bottom - r.Top > 1);
    }

    public static IntPtr Foreground()
    {
        return GetForegroundWindow();
    }

    public static string WindowJson(IntPtr h)
    {
        StringBuilder b = new StringBuilder();
        AppendWindow(b, h, GetForegroundWindow());
        return b.ToString();
    }

    static void AppendWindow(StringBuilder b, IntPtr h, IntPtr fg)
    {
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        string name = ProcessName(pid);
        if (name == "ApplicationFrameHost")
        {
            uint app = AppPid(h, pid);
            if (app != pid)
            {
                pid = app;
                name = ProcessName(pid);
            }
        }
        RECT r = Bounds(h);
        b.Append("{\"hwnd\":").Append(h.ToInt64());
        b.Append(",\"title\":").Append(Js(Title(h)));
        b.Append(",\"process\":").Append(Js(name));
        b.Append(",\"pid\":").Append(pid);
        b.Append(",\"rect\":[").Append(r.Left).Append(',').Append(r.Top).Append(',').Append(r.Right).Append(',').Append(r.Bottom).Append(']');
        b.Append(",\"minimized\":").Append(IsIconic(h) ? "true" : "false");
        b.Append(",\"focused\":").Append(h == fg ? "true" : "false");
        b.Append('}');
    }

    // The window in front (hwnd 0 when there is none, e.g. during a switch).
    public static string FocusJson()
    {
        IntPtr fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) return "{\"hwnd\":0,\"title\":\"\",\"process\":\"\",\"pid\":0,\"rect\":[0,0,0,0],\"minimized\":false,\"focused\":false}";
        return WindowJson(fg);
    }

    // Top-level windows in Z order (front first).
    public static string WindowsJson(int max)
    {
        IntPtr fg = GetForegroundWindow();
        List<IntPtr> all = new List<IntPtr>();
        EnumWindows(delegate(IntPtr h, IntPtr unused)
        {
            all.Add(h);
            return true;
        }, IntPtr.Zero);
        StringBuilder b = new StringBuilder("{\"windows\":[");
        int n = 0;
        foreach (IntPtr h in all)
        {
            if (n >= max) break;
            if (!Listed(h)) continue;
            if (n > 0) b.Append(',');
            AppendWindow(b, h, fg);
            n++;
        }
        b.Append("]}");
        return b.ToString();
    }

    // Brings a window to the front. Windows only lets the app sir last used take the
    // foreground, so this tries the polite way first, then the usual workarounds.
    public static bool FocusWindow(long handle)
    {
        IntPtr h = new IntPtr(handle);
        if (!IsWindow(h)) throw new Exception("That window has closed.");
        if (IsHungAppWindow(h)) throw new Exception("That window isn't responding.");
        if (IsIconic(h))
        {
            ShowWindowAsync(h, 9); // SW_RESTORE, without waiting on the app
            // Some apps restore slowly: wait until the window is back (up to 500 ms), then settle.
            for (int wait = 0; wait < 20 && IsIconic(h); wait++) Thread.Sleep(25);
            Thread.Sleep(40);
        }
        if (TryFront(h)) return true;
        // An empty mouse event makes this helper the last source of input.
        Send(new INPUT[] { Mouse(0, 0) });
        if (TryFront(h)) return true;
        // Alt held while switching lifts the foreground lock. An unassigned key (0xE8) tapped
        // while Alt is down keeps the Alt release from opening a menu bar.
        bool ok = false;
        Key(0x12, false);
        try
        {
            Key(0xE8, false);
            Key(0xE8, true);
            ok = TryFront(h);
        }
        finally
        {
            Key(0x12, true); // never leave Alt held down
        }
        if (ok) return true;
        // Last resort: share input state with the window in front for a moment.
        uint unused;
        uint fgThread = GetWindowThreadProcessId(GetForegroundWindow(), out unused);
        uint me = GetCurrentThreadId();
        bool attached = fgThread != 0 && fgThread != me && AttachThreadInput(me, fgThread, true);
        try
        {
            BringWindowToTop(h);
            SetForegroundWindow(h);
        }
        finally
        {
            if (attached) AttachThreadInput(me, fgThread, false);
        }
        Thread.Sleep(60);
        return IsFront(h);
    }

    static bool TryFront(IntPtr h)
    {
        SetForegroundWindow(h);
        // The switch is usually instant, but a busy app can take a few moments.
        for (int i = 0; i < 8; i++)
        {
            Thread.Sleep(25);
            if (IsFront(h)) return true;
        }
        return false;
    }

    static bool IsFront(IntPtr h)
    {
        IntPtr fg = GetForegroundWindow();
        return fg == h || GetAncestor(fg, 3) == h; // GA_ROOTOWNER: a dialog of that window counts
    }

    // ---- The minimize strip: a slim, topmost bar for the ULTRON window ----

    static IntPtr savedHwnd = IntPtr.Zero;
    static int savedStyle;
    static int savedExStyle;
    static RECT savedRect;
    static WINDOWPLACEMENT savedPlacement;
    static bool savedValid = false;
    static int miniLeft, miniTop, miniWidth, miniHeight;
    static int miniTitlePx = -1;
    static double miniTitleScale = 0;

    static int FindScore(IntPtr h, string want)
    {
        if (!IsWindowVisible(h) || Cloaked(h)) return 0;
        if ((GetWindowLong(h, GWL_EXSTYLE) & WS_EX_TOOLWINDOW) != 0) return 0;
        string t = Title(h).Trim();
        if (t.Length == 0) return 0;
        if (t.IndexOf("installer", StringComparison.OrdinalIgnoreCase) >= 0) return 0;
        // Only the app window whose title is exactly ULTRON: a browser tab or page that
        // merely mentions ULTRON in its title is some other window. No browser gets priority.
        if (!string.Equals(t, want, StringComparison.OrdinalIgnoreCase)) return 0;
        return 100;
    }

    // The ULTRON window: exact title match (the one in front first, else the first exact match).
    static IntPtr FindUltron(string want)
    {
        if (string.IsNullOrEmpty(want)) want = "ULTRON";
        IntPtr fg = GetForegroundWindow();
        if (fg != IntPtr.Zero && FindScore(fg, want) > 0) return fg;
        IntPtr best = IntPtr.Zero;
        int bestScore = 0;
        EnumWindows(delegate(IntPtr h, IntPtr unused)
        {
            int s = FindScore(h, want);
            if (s > bestScore) { bestScore = s; best = h; }
            return true;
        }, IntPtr.Zero);
        return best;
    }

    static WINDOWPLACEMENT Placement(IntPtr h)
    {
        WINDOWPLACEMENT p = new WINDOWPLACEMENT();
        p.length = Marshal.SizeOf(typeof(WINDOWPLACEMENT));
        GetWindowPlacement(h, ref p);
        return p;
    }

    static string BoundsJson(int left, int top, int width, int height)
    {
        return "{\"left\":" + left + ",\"top\":" + top + ",\"width\":" + width + ",\"height\":" + height + "}";
    }

    // A rectangle with a flat top and rounded bottom corners only. The rounded rectangle is
    // drawn with its top corners above the top edge, then cut back to the window rectangle.
    static IntPtr BottomRoundRegion(int left, int top, int width, int height, int radius)
    {
        if (width <= 0 || height <= 0) return CreateRectRgn(0, 0, 0, 0);
        radius = Math.Max(0, Math.Min(radius, Math.Min(width / 2, height)));
        if (radius == 0) return CreateRectRgn(left, top, left + width, top + height);
        IntPtr shape = CreateRoundRectRgn(left, top - 2 * radius, left + width, top + height, 2 * radius, 2 * radius);
        IntPtr clip = CreateRectRgn(left, top, left + width, top + height);
        CombineRgn(shape, shape, clip, 1); // RGN_AND
        DeleteObject(clip);
        return shape;
    }

    // Waits for a maximized or minimized window to settle back to its normal size, so the
    // browser frame can be measured true (the restore animation is not instant).
    // False when the window did not settle in time (still maximized/minimized, or gone).
    static bool WaitSettled(IntPtr h, int maxMs)
    {
        int lastW = -1, lastH = -1, lastL = 0, lastT = 0, stable = 0;
        var sw = System.Diagnostics.Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < maxMs)
        {
            if (!IsWindow(h)) return false;
            Thread.Sleep(35);
            if (IsIconic(h) || IsZoomed(h)) { stable = 0; continue; }
            RECT r = Bounds(h);
            int w = r.Right - r.Left, hh = r.Bottom - r.Top;
            if (w > 0 && hh > 0 && w == lastW && hh == lastH && r.Left == lastL && r.Top == lastT) stable++;
            else { stable = 0; lastL = r.Left; lastT = r.Top; lastW = w; lastH = hh; }
            if (stable >= 3) return true;
        }
        return false;
    }

    static string OriginalJson()
    {
        StringBuilder b = new StringBuilder();
        b.Append("{\"left\":").Append(savedRect.Left).Append(",\"top\":").Append(savedRect.Top);
        b.Append(",\"right\":").Append(savedRect.Right).Append(",\"bottom\":").Append(savedRect.Bottom);
        b.Append(",\"style\":").Append(savedStyle).Append(",\"exStyle\":").Append(savedExStyle);
        b.Append(",\"showCmd\":").Append(savedPlacement.showCmd);
        b.Append(",\"normalLeft\":").Append(savedPlacement.normalPosition.Left);
        b.Append(",\"normalTop\":").Append(savedPlacement.normalPosition.Top);
        b.Append(",\"normalRight\":").Append(savedPlacement.normalPosition.Right);
        b.Append(",\"normalBottom\":").Append(savedPlacement.normalPosition.Bottom);
        b.Append("}");
        return b.ToString();
    }

    // Shrinks the ULTRON window into the quiet top slip: a plain borderless sheet fused to the
    // top edge, with smooth DWM-rounded bottom corners and no lip or border drawn by the page.
    // width, height and top are page (CSS) pixels; scale converts them to screen pixels.
    // hasOriginal/o*/n* carry the pre-strip snapshot the core kept, so a helper restart between
    // the restore step and the shrink step still puts the window back as it was.
    public static string WindowMini(string title, int width, int height, int top, int chromeW, int chromeH, double scale, int radius, bool hasOriginal, int oL, int oT, int oR, int oB, int oStyle, int oEx, int oShow, int nL, int nT, int nR, int nB)
    {
        IntPtr h = FindUltron(title);
        if (h == IntPtr.Zero) throw new Exception("No ULTRON window found.");
        if (!IsWindow(h)) throw new Exception("The ULTRON window has closed.");
        double s = scale > 0 ? Math.Max(0.5, Math.Min(4.0, scale)) : 1.0;
        int screenW = GetSystemMetrics(0), screenH = GetSystemMetrics(1);
        int cssW = width <= 0 ? Math.Min(680, Math.Max(320, (int)(screenW / s) - 24)) : width;
        int pxW = (int)Math.Round(cssW * s);
        pxW = Math.Max((int)Math.Round(200 * s), Math.Min(pxW, screenW));
        int pxH = (int)Math.Round((height <= 0 ? 56 : height) * s);
        pxH = Math.Max((int)Math.Round(24 * s), Math.Min(pxH, screenH));
        int pxTop = (int)Math.Round(Math.Max(0, top) * s);
        pxTop = Math.Max(0, Math.Min(pxTop, Math.Max(0, screenH - pxH)));
        int left = Math.Max(0, (screenW - pxW) / 2);
        int cornerR = (int)Math.Round(Math.Max(0, Math.Min(120, radius)) * s);

        bool same = savedValid && savedHwnd == h && IsWindow(savedHwnd);
        if (!same)
        {
            savedHwnd = h;
            if (hasOriginal && oR > oL && oB > oT)
            {
                // The core still holds the snapshot from before the window was restored (the
                // helper may have restarted since): reuse it instead of saving the restored frame.
                savedStyle = oStyle;
                savedExStyle = oEx;
                savedRect = new RECT { Left = oL, Top = oT, Right = oR, Bottom = oB };
                savedPlacement = new WINDOWPLACEMENT();
                savedPlacement.length = Marshal.SizeOf(typeof(WINDOWPLACEMENT));
                savedPlacement.showCmd = oShow;
                savedPlacement.normalPosition = new RECT { Left = nL, Top = nT, Right = nR, Bottom = nB };
            }
            else
            {
                savedStyle = GetWindowLong(h, GWL_STYLE);
                savedExStyle = GetWindowLong(h, GWL_EXSTYLE);
                savedPlacement = Placement(h);
                savedRect = Bounds(h);
            }
            savedValid = true;
        }
        if (IsIconic(h) || IsZoomed(h))
        {
            // The page measured its browser frame while the window was maximized (or minimized);
            // that frame is not the same as the restored one. Restore first and let the page
            // measure again, so the strip can hide the whole title bar at the top edge.
            ShowWindowAsync(h, SW_RESTORE);
            if (!WaitSettled(h, 1500)) throw new Exception("The ULTRON window did not return to its normal size. Try again.");
            return "{\"ok\":true,\"mini\":false,\"remeasure\":true,\"original\":" + OriginalJson() + "}";
        }
        // What the browser draws around its page (title bar, borders), as measured by the page
        // just before shrinking. Without it a browser app window keeps its own title bar in the strip.
        int cw = Math.Max(0, chromeW), ch = Math.Max(0, chromeH);
        RECT preOuter;
        GetWindowRect(h, out preOuter);
        RECT preClient = new RECT();
        GetClientRect(h, out preClient);
        int preClientW = preClient.Right - preClient.Left;
        int preClientH = preClient.Bottom - preClient.Top;
        int preOuterH = preOuter.Bottom - preOuter.Top;
        // Edge draws its own title bar inside the top of the window. Measure it before the
        // style change so the page can start at the top edge and the title bar stays hidden.
        // WS_POPUP drops the 1px top border of the normal frame.
        bool wasPopup = (GetWindowLong(h, GWL_STYLE) & WS_POPUP) != 0;
        int titleH;
        if (wasPopup && miniTitlePx >= 0 && Math.Abs(miniTitleScale - s) < 0.01)
        {
            titleH = miniTitlePx;
        }
        else if (wasPopup)
        {
            // The helper restarted while the strip was already showing: Edge's app title bar.
            titleH = (int)Math.Round(30 * s);
        }
        else
        {
            titleH = (pxW > 0 && ch > 0) ? Math.Max(0, preClientH - Math.Max(0, preOuterH - ch) - 1) : 0;
            int maxTitle = Math.Max((int)Math.Round(16 * s), Math.Min(ch > 0 ? ch : (int)Math.Round(60 * s), (int)Math.Round(80 * s)));
            if (titleH <= 0 || titleH > maxTitle)
            {
                // Fallback when the page could not measure its browser frame: Edge's app title bar.
                titleH = ch > 0 ? Math.Max(0, ch - (int)Math.Round(8 * s)) : (int)Math.Round(30 * s);
                if (titleH > (int)Math.Round(80 * s)) titleH = (int)Math.Round(30 * s);
            }
            if (!wasPopup && ch > 0 && titleH > 0)
            {
                miniTitlePx = titleH;
                miniTitleScale = s;
            }
        }
        SetWindowRgn(h, IntPtr.Zero, true);
        int miniStyle = (savedStyle & ~(WS_CAPTION | WS_BORDER | WS_DLGFRAME | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_SYSMENU | WS_MAXIMIZE)) | WS_POPUP | WS_VISIBLE;
        int miniExStyle = savedExStyle & ~(WS_EX_WINDOWEDGE | WS_EX_CLIENTEDGE | WS_EX_STATICEDGE);
        SetWindowLong(h, GWL_STYLE, miniStyle);
        SetWindowLong(h, GWL_EXSTYLE, miniExStyle);
        int regionX = 0, regionY = 0, regionW = pxW, regionH = pxH;
        if (cw > 0 || ch > 0)
        {
            // A browser app window draws its title bar inside the window, so the page cannot fill
            // the requested strip size directly. Make the window larger by the measured browser
            // overhead, then clip the window to the page area: only the strip shows, and clicks
            // in the clipped part fall through to the windows below.
            int sideBefore = Math.Max(0, ((preOuter.Right - preOuter.Left) - preClientW) / 2);
            int bottomBefore = Math.Max(0, ((preOuter.Bottom - preOuter.Top) - preClientH));
            int barH = Math.Max(0, ch - bottomBefore);
            int side = cw >= 2 * sideBefore ? sideBefore : Math.Max(0, cw / 2);
            int outerW = pxW + Math.Max(cw, 2 * side);
            int outerH = pxH + Math.Max(ch, barH + bottomBefore);
            int outerLeft = left - side;
            int outerTop = pxTop - barH;
            SetWindowPos(h, HWND_TOPMOST, outerLeft, outerTop, outerW, outerH, SWP_FRAMECHANGED | SWP_SHOWWINDOW);
            RECT o;
            GetWindowRect(h, out o);
            RECT c = new RECT();
            GetClientRect(h, out c);
            POINT cOrg = new POINT();
            cOrg.X = 0; cOrg.Y = 0;
            ClientToScreen(h, ref cOrg);
            int clientW = c.Right - c.Left;
            int clientH = c.Bottom - c.Top;
            int sideL = Math.Max(0, cOrg.X - o.Left);
            int sideR = Math.Max(0, o.Right - (cOrg.X + clientW));
            int topRel = Math.Max(0, cOrg.Y - o.Top);
            int bottomGap = Math.Max(0, o.Bottom - (cOrg.Y + clientH));
            int wantClientH = pxH + titleH;
            if (clientW != pxW || clientH != wantClientH)
            {
                // WS_POPUP has slightly smaller hidden borders than the normal frame. Fit the
                // outer window so the page area (client minus the browser's top title bar) is
                // exactly pxW x pxH, and lift the window by the title bar so the page starts
                // at the top edge of the screen with no browser title bar on view.
                SetWindowPos(h, HWND_TOPMOST, left - sideL, pxTop - topRel - titleH, pxW + sideL + sideR, wantClientH + topRel + bottomGap, SWP_FRAMECHANGED | SWP_SHOWWINDOW);
                GetWindowRect(h, out o);
                GetClientRect(h, out c);
                cOrg.X = 0; cOrg.Y = 0;
                ClientToScreen(h, ref cOrg);
                clientW = c.Right - c.Left;
                clientH = c.Bottom - c.Top;
                sideL = Math.Max(0, cOrg.X - o.Left);
                sideR = Math.Max(0, o.Right - (cOrg.X + clientW));
                topRel = Math.Max(0, cOrg.Y - o.Top);
                bottomGap = Math.Max(0, o.Bottom - (cOrg.Y + clientH));
                if (clientW != pxW || clientH != wantClientH)
                {
                    SetWindowPos(h, HWND_TOPMOST, left - sideL, pxTop - topRel - titleH, pxW + sideL + sideR, wantClientH + topRel + bottomGap, SWP_FRAMECHANGED | SWP_SHOWWINDOW);
                    GetWindowRect(h, out o);
                    GetClientRect(h, out c);
                    cOrg.X = 0; cOrg.Y = 0;
                    ClientToScreen(h, ref cOrg);
                }
            }
            int pageX = cOrg.X;
            int pageY = cOrg.Y + titleH;
            if (pageX < o.Left) pageX = o.Left;
            if (pageY < o.Top) pageY = o.Top;
            if (pageX + pxW > o.Right) pageX = Math.Max(o.Left, o.Right - pxW);
            if (pageY + pxH > o.Bottom) pageY = Math.Max(o.Top, o.Bottom - pxH);
            regionX = pageX - o.Left;
            regionY = pageY - o.Top;
            regionW = pxW;
            regionH = pxH;
            miniLeft = pageX; miniTop = pageY; miniWidth = pxW; miniHeight = pxH;
        }
        else
        {
            SetWindowPos(h, HWND_TOPMOST, left, pxTop, pxW, pxH, SWP_FRAMECHANGED | SWP_SHOWWINDOW);
            RECT actual = Bounds(h);
            int actualW = actual.Right - actual.Left;
            int actualH = actual.Bottom - actual.Top;
            int visibleW = Math.Min(pxW, actualW);
            int visibleH = Math.Min(pxH, actualH);
            if (visibleW < 40 || visibleH < 16) { visibleW = pxW; visibleH = pxH; }
            if (actual.Left != left || actual.Top != pxTop) SetWindowPos(h, HWND_TOPMOST, left, pxTop, 0, 0, SWP_NOSIZE | SWP_SHOWWINDOW);
            miniLeft = left; miniTop = pxTop; miniWidth = visibleW; miniHeight = visibleH;
            regionX = 0;
            regionY = 0;
            regionW = visibleW;
            regionH = visibleH;
        }
        // The corners: the window is a plain rectangle fused to the top edge (its top 30px sit
        // above the screen). Windows 11 rounds the two visible bottom corners with the desktop
        // compositor, which draws a smooth anti-aliased curve. If that is not available (Windows
        // 10), a clipped region with the same bottom-only radius is the fallback.
        int roundPref = 2; // DWMWCP_ROUND
        bool dwmRound = false;
        try { dwmRound = DwmSetWindowAttribute(h, DWMWA_WINDOW_CORNER_PREFERENCE, ref roundPref, 4) == 0; } catch (Exception) { }
        try { int noBorder2 = DWMWA_COLOR_NONE; DwmSetWindowAttribute(h, DWMWA_BORDER_COLOR, ref noBorder2, 4); } catch (Exception) { }
        if (dwmRound)
        {
            SetWindowRgn(h, IntPtr.Zero, true);
        }
        else
        {
            IntPtr rgn = BottomRoundRegion(regionX, regionY, regionW, regionH, cornerR);
            if (SetWindowRgn(h, rgn, true) == 0) DeleteObject(rgn);
        }
        // Only take focus when entering the strip; a dropped answer that resizes the sheet
        // must not pull focus away from the app the user moved to.
        if (!wasPopup) SetForegroundWindow(h);
        return "{\"ok\":true,\"mini\":true,\"hwnd\":" + h.ToInt64() + ",\"bounds\":" + BoundsJson(miniLeft, miniTop, miniWidth, miniHeight) + ",\"original\":" + OriginalJson() + "}";
    }

    public static string WindowRestore(string title, bool hasOriginal, int left, int top, int right, int bottom, int style, int exStyle, int showCmd, int nl, int nt, int nr, int nb)
    {
        IntPtr h = IntPtr.Zero;
        bool fromSaved = false;
        if (savedValid && IsWindow(savedHwnd)) { h = savedHwnd; fromSaved = true; }
        else if (hasOriginal)
        {
            h = FindUltron(title);
            if (h == IntPtr.Zero) return "{\"ok\":false,\"mini\":false,\"restored\":false,\"error\":\"No ULTRON window found.\"}";
        }
        else
        {
            return "{\"ok\":false,\"mini\":false,\"restored\":false,\"error\":\"No saved window layout.\"}";
        }
        if (fromSaved)
        {
            left = savedRect.Left; top = savedRect.Top; right = savedRect.Right; bottom = savedRect.Bottom;
            style = savedStyle; exStyle = savedExStyle;
            showCmd = savedPlacement.showCmd;
            nl = savedPlacement.normalPosition.Left; nt = savedPlacement.normalPosition.Top;
            nr = savedPlacement.normalPosition.Right; nb = savedPlacement.normalPosition.Bottom;
        }
        bool wasTopmost = (exStyle & WS_EX_TOPMOST) != 0;
        bool wasMax = showCmd == SW_SHOWMAXIMIZED;
        bool wasMin = showCmd == 2 || showCmd == 7; // SW_SHOWMINIMIZED, SW_SHOWMINNOACTIVE
        SetWindowRgn(h, IntPtr.Zero, true);
        SetWindowLong(h, GWL_STYLE, style & ~WS_MAXIMIZE);
        SetWindowLong(h, GWL_EXSTYLE, exStyle);
        // Restore default Windows 11 DWM border and corner preference.
        try { int defBorder = DWMWA_COLOR_DEFAULT; DwmSetWindowAttribute(h, DWMWA_BORDER_COLOR, ref defBorder, 4); } catch (Exception) { }
        try { int defRound = DWMWCP_DEFAULT; DwmSetWindowAttribute(h, DWMWA_WINDOW_CORNER_PREFERENCE, ref defRound, 4); } catch (Exception) { }
        SetWindowPos(h, wasTopmost ? HWND_TOPMOST : HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_FRAMECHANGED);
        bool placed = false;
        if (nr > nl && nb > nt)
        {
            WINDOWPLACEMENT p = new WINDOWPLACEMENT();
            p.length = Marshal.SizeOf(typeof(WINDOWPLACEMENT));
            p.flags = 0;
            p.showCmd = wasMax ? SW_SHOWMAXIMIZED : SW_SHOWNORMAL;
            p.minPosition.X = 0; p.minPosition.Y = 0;
            p.maxPosition.X = 0; p.maxPosition.Y = 0;
            p.normalPosition.Left = nl; p.normalPosition.Top = nt; p.normalPosition.Right = nr; p.normalPosition.Bottom = nb;
            placed = SetWindowPlacement(h, ref p);
        }
        if (!placed)
        {
            int w = Math.Max(200, right - left), hh = Math.Max(120, bottom - top);
            placed = SetWindowPos(h, wasTopmost ? HWND_TOPMOST : HWND_NOTOPMOST, left, top, w, hh, SWP_FRAMECHANGED | SWP_SHOWWINDOW);
        }
        if (!placed) return "{\"ok\":false,\"mini\":false,\"restored\":false,\"error\":\"Windows did not let me put the ULTRON window back.\"}";
        ShowWindowAsync(h, wasMax ? SW_SHOWMAXIMIZED : SW_SHOWNORMAL);
        // Check that the window really went back: still open, not minimized, maximized
        // again if it was, and its normal size back (not the tiny strip).
        bool settled = false;
        RECT r = new RECT();
        for (int i = 0; i < 40; i++)
        {
            if (!IsWindow(h)) break;
            if (!IsIconic(h) && (!wasMax || IsZoomed(h)))
            {
                r = Bounds(h);
                int w = r.Right - r.Left, hh = r.Bottom - r.Top;
                if (w > 50 && hh > 50)
                {
                    if (wasMax || wasMin) settled = true;
                    else
                    {
                        int wantW = Math.Max(1, right - left), wantH = Math.Max(1, bottom - top);
                        if (Math.Abs(w - wantW) <= 80 && Math.Abs(hh - wantH) <= 80) settled = true;
                    }
                }
            }
            if (settled) break;
            Thread.Sleep(30);
        }
        if (!settled)
        {
            bool gone = !IsWindow(h);
            return "{\"ok\":false,\"mini\":false,\"restored\":false,\"error\":" + Js(gone ? "The ULTRON window has closed." : "The ULTRON window did not return to its old place.") + "}";
        }
        SetForegroundWindow(h);
        savedValid = false;
        savedHwnd = IntPtr.Zero;
        miniTitlePx = -1;
        miniTitleScale = 0;
        return "{\"ok\":true,\"mini\":false,\"restored\":true,\"bounds\":" + BoundsJson(r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top) + "}";
    }

    public static string WindowState(string title)
    {
        bool tracked = savedValid && IsWindow(savedHwnd);
        IntPtr h = tracked ? savedHwnd : FindUltron(title);
        if (h == IntPtr.Zero) return "{\"ok\":true,\"mini\":false}";
        if (tracked)
        {
            return "{\"ok\":true,\"mini\":true,\"hwnd\":" + h.ToInt64() + ",\"bounds\":" + BoundsJson(miniLeft, miniTop, miniWidth, miniHeight) + "}";
        }
        RECT r = Bounds(h);
        return "{\"ok\":true,\"mini\":false,\"hwnd\":" + h.ToInt64() + ",\"bounds\":" + BoundsJson(r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top) + "}";
    }

    // ---- JSON for big answers (ConvertTo-Json is slow); pure ASCII so any console survives it ----

    public static string Js(string s)
    {
        if (s == null) return "null";
        StringBuilder b = new StringBuilder(s.Length + 2);
        b.Append('"');
        foreach (char c in s)
        {
            if (c == '"') b.Append("\\\"");
            else if (c == '\\') b.Append("\\\\");
            else if (c < 0x20 || c > 0x7e) b.Append("\\u").Append(((int)c).ToString("x4"));
            else b.Append(c);
        }
        b.Append('"');
        return b.ToString();
    }

    // ---- The mouse and keyboard ----

    public static int[] Cursor()
    {
        POINT p;
        GetCursorPos(out p);
        return new int[] { p.X, p.Y };
    }

    // Glides the cursor so sir can see where Ultron is going.
    public static void Move(int x, int y, bool smooth)
    {
        if (smooth)
        {
            POINT p;
            GetCursorPos(out p);
            int steps = 14;
            for (int i = 1; i < steps; i++)
            {
                double t = (double)i / steps;
                double e = t < 0.5 ? 2 * t * t : 1 - Math.Pow(-2 * t + 2, 2) / 2;
                SetCursorPos((int)Math.Round(p.X + (x - p.X) * e), (int)Math.Round(p.Y + (y - p.Y) * e));
                Thread.Sleep(12);
            }
        }
        if (!SetCursorPos(x, y))
            throw new Exception("Windows did not let me move the mouse cursor (error " + Marshal.GetLastWin32Error() + "). The PC may be locked or another program is blocking the mouse.");
        POINT q;
        if (!GetCursorPos(out q) || Math.Abs(q.X - x) > 2 || Math.Abs(q.Y - y) > 2)
            throw new Exception("The mouse cursor did not move to the target. The PC may be locked or another program is blocking the mouse.");
    }

    static INPUT Mouse(uint flags, uint data)
    {
        INPUT i = new INPUT();
        i.type = INPUT_MOUSE;
        i.u.mi.dwFlags = flags;
        i.u.mi.mouseData = data;
        return i;
    }

    // Best effort, for the focus tricks that must still try every step if input is blocked.
    static void Send(INPUT[] inputs)
    {
        SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
    }

    // Real input: SendInput returns how many events Windows inserted. Fewer means the app
    // in front is elevated, the PC is locked or another process blocked it, so report that
    // instead of claiming a click or text that never happened.
    static void SendInputs(INPUT[] inputs)
    {
        uint n = (uint)inputs.Length;
        if (SendInput(n, inputs, Marshal.SizeOf(typeof(INPUT))) != n)
        {
            int code = Marshal.GetLastWin32Error();
            throw new Exception("Windows blocked the input" + (code != 0 ? " (error " + code + ")" : "") + ". The app in front may be running as administrator, or the PC is locked.");
        }
    }

    static uint DownFlag(string button)
    {
        if (button == "right") return MOUSEEVENTF_RIGHTDOWN;
        if (button == "middle") return MOUSEEVENTF_MIDDLEDOWN;
        return MOUSEEVENTF_LEFTDOWN;
    }

    static uint UpFlag(string button)
    {
        if (button == "right") return MOUSEEVENTF_RIGHTUP;
        if (button == "middle") return MOUSEEVENTF_MIDDLEUP;
        return MOUSEEVENTF_LEFTUP;
    }

    public static void Down(string button) { SendInputs(new INPUT[] { Mouse(DownFlag(button), 0) }); }

    public static void Up(string button) { SendInputs(new INPUT[] { Mouse(UpFlag(button), 0) }); }

    // Let go of held keys from index 'from' down to 0: best effort, never hides the first error.
    static void ReleaseKeys(int[] vks, int from)
    {
        for (int i = from; i >= 0; i--)
        {
            try { SendInputs(new INPUT[] { KeyInput((ushort)vks[i], true) }); }
            catch { /* already failing: still try to release the rest */ }
            Thread.Sleep(5);
        }
    }

    public static void Click(string button, int count, int[] hold)
    {
        int held = 0;
        try
        {
            if (hold != null)
            {
                for (; held < hold.Length; held++)
                {
                    SendInputs(new INPUT[] { KeyInput((ushort)hold[held], false) });
                    Thread.Sleep(10);
                }
            }
            for (int i = 0; i < count; i++)
            {
                try { SendInputs(new INPUT[] { Mouse(DownFlag(button), 0), Mouse(UpFlag(button), 0) }); }
                catch
                {
                    // SendInput inserted only the button-down: let go so no button stays held.
                    try { Send(new INPUT[] { Mouse(UpFlag(button), 0) }); } catch { }
                    throw;
                }
                if (i < count - 1) Thread.Sleep(45);
            }
        }
        finally
        {
            if (held > 0) ReleaseKeys(hold, held - 1); // a stuck Ctrl or Shift would change what comes next
        }
    }

    public static void Wheel(int dx, int dy)
    {
        if (dy != 0) SendInputs(new INPUT[] { Mouse(MOUSEEVENTF_WHEEL, unchecked((uint)(dy * 120))) });
        if (dx != 0) SendInputs(new INPUT[] { Mouse(MOUSEEVENTF_HWHEEL, unchecked((uint)(dx * 120))) });
    }

    static bool Extended(ushort vk)
    {
        // navigation, arrows, right ctrl/alt, Windows keys, AND media/volume keys (0xAD..0xB3)
        return (vk >= 0x21 && vk <= 0x28) || vk == 0x2C || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C || vk == 0x5D || (vk >= 0xAD && vk <= 0xB3);
    }

    static INPUT KeyInput(ushort vk, bool up)
    {
        INPUT i = new INPUT();
        i.type = INPUT_KEYBOARD;
        i.u.ki.wVk = vk;
        uint flags = up ? KEYEVENTF_KEYUP : 0;
        if (Extended(vk)) flags |= KEYEVENTF_EXTENDEDKEY;
        i.u.ki.dwFlags = flags;
        return i;
    }

    // Best effort, for the focus tricks that run before the real keystrokes.
    static void Key(ushort vk, bool up)
    {
        Send(new INPUT[] { KeyInput(vk, up) });
    }

    public static void Keys(int[] vks)
    {
        int down = 0;
        try
        {
            for (; down < vks.Length; down++)
            {
                SendInputs(new INPUT[] { KeyInput((ushort)vks[down], false) });
                Thread.Sleep(10);
            }
        }
        catch
        {
            if (down > 0) ReleaseKeys(vks, down - 1); // let go of modifiers if the combo could not start
            throw;
        }
        Exception first = null;
        for (int i = vks.Length - 1; i >= 0; i--)
        {
            try { SendInputs(new INPUT[] { KeyInput((ushort)vks[i], true) }); }
            catch (Exception e) { if (first == null) first = e; }
            Thread.Sleep(10);
        }
        if (first != null) throw first;
    }

    static bool InCorner()
    {
        POINT p;
        GetCursorPos(out p);
        return p.X <= CORNER && p.Y <= CORNER;
    }

    // Types text. Long text takes a while, so sir's emergency stop (pushing the mouse into
    // the top-left corner) also works in the middle of typing.
    public static void Text(string text)
    {
        bool cornerAtStart = InCorner();
        int n = 0;
        foreach (char c in text)
        {
            if (!cornerAtStart && (++n % 8) == 0 && InCorner())
            {
                throw new Exception("Stopped: sir moved the mouse into the top-left corner (the emergency stop). Ask sir before using the mouse or keyboard again.");
            }
            if (c == '\r') continue;
            if (c == '\n')
            {
                try { SendInputs(new INPUT[] { KeyInput(0x0D, false), KeyInput(0x0D, true) }); }
                catch { try { Send(new INPUT[] { KeyInput(0x0D, true) }); } catch { } throw; }
                continue;
            }
            if (c == '\t')
            {
                try { SendInputs(new INPUT[] { KeyInput(0x09, false), KeyInput(0x09, true) }); }
                catch { try { Send(new INPUT[] { KeyInput(0x09, true) }); } catch { } throw; }
                continue;
            }
            INPUT down = new INPUT();
            down.type = INPUT_KEYBOARD;
            down.u.ki.wScan = c;
            down.u.ki.dwFlags = KEYEVENTF_UNICODE;
            INPUT up = new INPUT();
            up.type = INPUT_KEYBOARD;
            up.u.ki.wScan = c;
            up.u.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
            try { SendInputs(new INPUT[] { down, up }); }
            catch
            {
                // SendInput inserted only the key-down: let go of it so no key stays stuck.
                try { Send(new INPUT[] { up }); } catch { }
                throw;
            }
            Thread.Sleep(5);
        }
    }
}

// A grayscale copy of part of the screen, ready for Windows OCR.
public class UltronGrab
{
    public byte[] Pixels;
    public int Width;
    public int Height;
    public double Scale;
    public int Left;
    public int Top;
    public int SourceWidth;
    public int SourceHeight;
}

// Collects OCR words into lines with screen rectangles, and writes them as JSON.
public class UltronOcrText
{
    readonly UltronGrab grab;
    readonly StringBuilder json = new StringBuilder("{\"lines\":[");
    StringBuilder text;
    StringBuilder words;
    int lines;
    int left, top, right, bottom;

    public UltronOcrText(UltronGrab g)
    {
        grab = g;
    }

    public void Line()
    {
        Flush();
        text = new StringBuilder();
        words = new StringBuilder();
        left = top = int.MaxValue;
        right = bottom = int.MinValue;
    }

    public void Word(string w, double x, double y, double width, double height)
    {
        if (text == null) Line();
        int l = grab.Left + (int)Math.Floor(x / grab.Scale);
        int t = grab.Top + (int)Math.Floor(y / grab.Scale);
        int r = grab.Left + (int)Math.Ceiling((x + width) / grab.Scale);
        int b = grab.Top + (int)Math.Ceiling((y + height) / grab.Scale);
        if (text.Length > 0)
        {
            text.Append(' ');
            words.Append(',');
        }
        text.Append(w);
        words.Append("{\"text\":").Append(UltronHands.Js(w)).Append(",\"rect\":[").Append(l).Append(',').Append(t).Append(',').Append(r).Append(',').Append(b).Append("]}");
        left = Math.Min(left, l);
        top = Math.Min(top, t);
        right = Math.Max(right, r);
        bottom = Math.Max(bottom, b);
    }

    void Flush()
    {
        if (text == null || text.Length == 0) return;
        if (lines++ > 0) json.Append(',');
        json.Append("{\"text\":").Append(UltronHands.Js(text.ToString()));
        json.Append(",\"rect\":[").Append(left).Append(',').Append(top).Append(',').Append(right).Append(',').Append(bottom).Append(']');
        json.Append(",\"words\":[").Append(words.ToString()).Append("]}");
        text = null;
    }

    public string Json(int ms)
    {
        Flush();
        json.Append("],\"ms\":").Append(ms);
        json.Append(",\"area\":[").Append(grab.Left).Append(',').Append(grab.Top).Append(',').Append(grab.Left + grab.SourceWidth).Append(',').Append(grab.Top + grab.SourceHeight).Append("]}");
        return json.ToString();
    }
}

// UI Automation: the controls of the window in front as a short numbered list, so Ultron
// can read and click an app without a picture. Runs on its own MTA thread with a time limit,
// because a slow app must never freeze the helper.
public static class UltronUia
{
    class Item
    {
        public int Index;
        public int Rank;
        public int Kind;
        public string Type;
        public string Name;
        public string Value;
        public int L, T, R, B;
        public bool Disabled;
        public bool Focused;
    }

    public static string Observe(int max, bool all, int timeoutMs)
    {
        IntPtr fg = UltronHands.WorkForeground();
        if (fg == IntPtr.Zero) throw new Exception("No other window is in front right now (the ULTRON strip is skipped). Use read_text or a screenshot instead.");
        string window = UltronHands.WindowJson(fg);
        int[] wr = UltronHands.WindowRect(fg);
        Stopwatch sw = Stopwatch.StartNew();
        string body = null;
        Exception error = null;
        Thread worker = new Thread(delegate()
        {
            try { body = Scan(fg, wr, Math.Max(0, max), all); }
            catch (Exception e) { error = e; }
        });
        worker.IsBackground = true;
        worker.SetApartmentState(ApartmentState.MTA);
        worker.Start();
        if (!worker.Join(timeoutMs)) throw new Exception("The window in front took too long to list its controls. Try read_text or a screenshot.");
        if (error != null) throw new Exception("Couldn't list the controls of the window in front (" + error.Message + ")");
        return "{\"window\":" + window + "," + body + ",\"ms\":" + sw.ElapsedMilliseconds + "}";
    }

    static string Scan(IntPtr hwnd, int[] wr, int max, bool all)
    {
        AutomationElement root = AutomationElement.FromHandle(hwnd);
        CacheRequest cr = new CacheRequest();
        cr.AutomationElementMode = AutomationElementMode.None;
        cr.TreeScope = TreeScope.Element;
        cr.Add(AutomationElement.ControlTypeProperty);
        cr.Add(AutomationElement.NameProperty);
        cr.Add(AutomationElement.BoundingRectangleProperty);
        cr.Add(AutomationElement.IsEnabledProperty);
        cr.Add(AutomationElement.HasKeyboardFocusProperty);
        cr.Add(AutomationElement.IsPasswordProperty);
        cr.Add(ValuePattern.ValueProperty);
        cr.Add(RangeValuePattern.ValueProperty);
        Condition onScreen = new AndCondition(Automation.ControlViewCondition, new PropertyCondition(AutomationElement.IsOffscreenProperty, false));
        AutomationElementCollection found;
        using (cr.Activate())
        {
            found = root.FindAll(TreeScope.Descendants, onScreen);
        }

        // element budget: very busy windows (big web pages) are cut short
        int budget = all ? 8000 : 4000;
        List<Item> items = new List<Item>();
        bool capped = found.Count > budget;
        int n = Math.Min(found.Count, budget);
        for (int i = 0; i < n; i++)
        {
            Item it = null;
            try { it = Describe(found[i], i, wr); }
            catch (Exception) { it = null; } // an element that vanished mid-scan is skipped
            if (it != null && !Repeats(items, it)) items.Add(it);
        }

        // interactive and named elements first, then shown in their on-screen order
        List<Item> chosen = new List<Item>(items);
        chosen.Sort(delegate(Item a, Item b) { return a.Rank != b.Rank ? a.Rank.CompareTo(b.Rank) : a.Index.CompareTo(b.Index); });
        if (chosen.Count > max) chosen.RemoveRange(max, chosen.Count - max);
        chosen.Sort(delegate(Item a, Item b) { return a.Index.CompareTo(b.Index); });

        StringBuilder sb = new StringBuilder("\"elements\":[");
        for (int k = 0; k < chosen.Count; k++)
        {
            Item it = chosen[k];
            if (k > 0) sb.Append(',');
            sb.Append("{\"id\":").Append(k + 1);
            sb.Append(",\"type\":").Append(UltronHands.Js(it.Type));
            sb.Append(",\"name\":").Append(UltronHands.Js(it.Name));
            if (it.Value != null) sb.Append(",\"value\":").Append(UltronHands.Js(it.Value));
            sb.Append(",\"rect\":[").Append(it.L).Append(',').Append(it.T).Append(',').Append(it.R).Append(',').Append(it.B).Append(']');
            if (it.Disabled) sb.Append(",\"enabled\":false");
            if (it.Focused) sb.Append(",\"focused\":true");
            sb.Append('}');
        }
        sb.Append("],\"total\":").Append(items.Count);
        sb.Append(",\"truncated\":").Append(capped || items.Count > chosen.Count ? "true" : "false");
        return sb.ToString();
    }

    static Item Describe(AutomationElement e, int index, int[] wr)
    {
        AutomationElement.AutomationElementInformation c = e.Cached;
        ControlType ct = c.ControlType;
        int kind = Kind(ct);
        if (kind == 0) return null;
        System.Windows.Rect r = c.BoundingRectangle;
        if (r.IsEmpty || r.Width < 2 || r.Height < 2) return null;
        // keep only the part inside the window, so the center is clickable
        int l = Math.Max(wr[0], (int)Math.Round(r.Left));
        int t = Math.Max(wr[1], (int)Math.Round(r.Top));
        int rr = Math.Min(wr[2], (int)Math.Round(r.Right));
        int b = Math.Min(wr[3], (int)Math.Round(r.Bottom));
        if (rr - l < 2 || b - t < 2) return null;
        string name = Clean(c.Name, 100);
        bool named = name.Length > 0;
        int rank;
        if (kind == 1) rank = named ? 0 : 2;
        else if (kind == 2) rank = 0;
        else if (kind == 3) { if (!named) return null; rank = 1; }
        else { if (!named) return null; rank = 2; }
        Item it = new Item();
        it.Index = index;
        it.Kind = kind;
        it.Type = TypeName(ct);
        it.Name = name;
        it.L = l;
        it.T = t;
        it.R = rr;
        it.B = b;
        it.Disabled = !c.IsEnabled;
        it.Focused = c.HasKeyboardFocus;
        it.Rank = it.Focused ? -1 : rank;
        if (!c.IsPassword) it.Value = ValueOf(e);
        return it;
    }

    static string ValueOf(AutomationElement e)
    {
        object v = e.GetCachedPropertyValue(ValuePattern.ValueProperty);
        string s = v as string;
        if (s != null)
        {
            s = Clean(s, 100);
            return s.Length > 0 ? s : null;
        }
        v = e.GetCachedPropertyValue(RangeValuePattern.ValueProperty);
        if (v is double) return ((double)v).ToString("0.##", CultureInfo.InvariantCulture);
        return null;
    }

    // 1 interactive, 2 holds a value, 3 text-like, 4 container, 0 noise (title bars, scroll bars, thumbs, separators)
    static int Kind(ControlType ct)
    {
        if (ct == ControlType.Button || ct == ControlType.CheckBox || ct == ControlType.Hyperlink || ct == ControlType.ListItem
            || ct == ControlType.MenuItem || ct == ControlType.RadioButton || ct == ControlType.SplitButton || ct == ControlType.TabItem
            || ct == ControlType.TreeItem || ct == ControlType.DataItem || ct == ControlType.HeaderItem) return 1;
        if (ct == ControlType.Edit || ct == ControlType.ComboBox || ct == ControlType.Document || ct == ControlType.Slider
            || ct == ControlType.Spinner || ct == ControlType.ProgressBar) return 2;
        if (ct == ControlType.Text || ct == ControlType.Image || ct == ControlType.StatusBar || ct == ControlType.Header
            || ct == ControlType.Custom || ct == ControlType.Calendar || ct == ControlType.ToolTip) return 3;
        if (ct == ControlType.Group || ct == ControlType.Pane || ct == ControlType.List || ct == ControlType.Tab
            || ct == ControlType.Tree || ct == ControlType.Table || ct == ControlType.DataGrid || ct == ControlType.ToolBar
            || ct == ControlType.Window || ct == ControlType.Menu) return 4;
        return 0;
    }

    static string TypeName(ControlType ct)
    {
        string p = ct.ProgrammaticName;
        int dot = p.LastIndexOf('.');
        return (dot >= 0 ? p.Substring(dot + 1) : p).ToLowerInvariant();
    }

    // Web pages often wrap a label in a link or button with the same name: list it once.
    static bool Repeats(List<Item> items, Item it)
    {
        if (it.Kind != 3) return false;
        for (int k = items.Count - 1; k >= 0 && k >= items.Count - 3; k--)
        {
            Item p = items[k];
            if (p.Name == it.Name && it.L >= p.L - 2 && it.T >= p.T - 2 && it.R <= p.R + 2 && it.B <= p.B + 2) return true;
        }
        return false;
    }

    // One line, no invisible characters, at most max characters.
    static string Clean(string s, int max)
    {
        if (string.IsNullOrEmpty(s)) return "";
        StringBuilder b = new StringBuilder(Math.Min(s.Length, max + 8));
        bool space = false;
        foreach (char c in s)
        {
            if (char.IsWhiteSpace(c) || char.IsControl(c)) { space = b.Length > 0; continue; }
            if (char.GetUnicodeCategory(c) == UnicodeCategory.Format) continue;
            if (space) { b.Append(' '); space = false; }
            b.Append(c);
            if (b.Length > max) break;
        }
        if (b.Length > max) return b.ToString(0, max - 3) + "...";
        return b.ToString();
    }
}
// ULTRON_HANDS_CS_END
'@

# UI Automation lives in WPF's assemblies: load them first, then compile against their files.
Add-Type -AssemblyName System.Drawing, UIAutomationClient, UIAutomationTypes, WindowsBase
$refs = foreach ($name in 'System.Drawing', 'UIAutomationClient', 'UIAutomationTypes', 'WindowsBase') {
  ([System.AppDomain]::CurrentDomain.GetAssemblies() | Where-Object { $_.GetName().Name -eq $name } | Select-Object -First 1).Location
}
Add-Type -ReferencedAssemblies $refs -TypeDefinition $source
[UltronHands]::Init()

function Get-Arg($a, [string]$name, $default) {
  if ($null -eq $a) { return $default }
  $v = $a.$name
  if ($null -eq $v) { return $default }
  return $v
}

# Windows OCR (WinRT) loads on first use: it takes a moment and the mouse doesn't need it.
$script:ocrEngine = $null
$script:ocrAwait = $null

function Initialize-Ocr {
  if ($null -ne $script:ocrEngine) { return }
  $engine = $null
  try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType = WindowsRuntime]
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  } catch {
    $engine = $null
  }
  if ($null -eq $engine) { throw "Windows OCR isn't available on this PC." }
  # PowerShell 5.1 can't await WinRT calls: turn them into .NET tasks and wait on those.
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  } | Select-Object -First 1
  $script:ocrAwait = $asTask.MakeGenericMethod([Windows.Media.Ocr.OcrResult])
  $script:ocrEngine = $engine
}

# Reads the text in a screen area (the window in front by default, or an image file).
# Rectangles come back in physical screen pixels.
function Invoke-Ocr($a) {
  Initialize-Ocr
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $maxDim = [int][Windows.Media.Ocr.OcrEngine]::MaxImageDimension
  $scale = [double](Get-Arg $a 'scale' 0)
  $file = Get-Arg $a 'file' $null
  if ($file) {
    $grab = [UltronHands]::GrabFile([string]$file, $scale, $maxDim)
  } else {
    $grab = [UltronHands]::GrabArea([int](Get-Arg $a 'left' 0), [int](Get-Arg $a 'top' 0), [int](Get-Arg $a 'width' 0), [int](Get-Arg $a 'height' 0), $scale, $maxDim)
  }
  $buffer = [System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions]::AsBuffer($grab.Pixels)
  $bitmap = [Windows.Graphics.Imaging.SoftwareBitmap]::CreateCopyFromBuffer($buffer, [Windows.Graphics.Imaging.BitmapPixelFormat]::Gray8, $grab.Width, $grab.Height)
  try {
    $task = $script:ocrAwait.Invoke($null, @($script:ocrEngine.RecognizeAsync($bitmap)))
    if (-not $task.Wait(20000)) { throw 'Reading the screen took too long.' }
    $out = New-Object UltronOcrText -ArgumentList $grab
    foreach ($line in $task.Result.Lines) {
      $out.Line()
      foreach ($word in $line.Words) {
        $r = $word.BoundingRect
        $out.Word($word.Text, $r.X, $r.Y, $r.Width, $r.Height)
      }
    }
    return $out.Json([int]$sw.ElapsedMilliseconds)
  } finally {
    $bitmap.Dispose()
  }
}

[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if (-not $line.Trim()) { continue }
  $id = $null
  try {
    $req = ConvertFrom-Json $line
    $id = $req.id
    $a = $req.args
    $result = @{}
    $raw = $null
    switch ([string]$req.cmd) {
      'screen' {
        $s = [UltronHands]::Screen()
        $result = @{
          primary = @{ left = $s[0]; top = $s[1]; width = $s[2]; height = $s[3] }
          virtual = @{ left = $s[4]; top = $s[5]; width = $s[6]; height = $s[7] }
        }
      }
      'capture' {
        $thumb = [UltronHands]::Capture([string]$a.path, [int]$a.left, [int]$a.top, [int]$a.width, [int]$a.height, [int]$a.outW, [int]$a.outH, [string](Get-Arg $a 'format' 'png'), [int](Get-Arg $a 'quality' 75))
        $result = @{ thumb = $thumb }
      }
      'cursor' { $c = [UltronHands]::Cursor(); $result = @{ x = $c[0]; y = $c[1] } }
      'move' { [UltronHands]::Move([int]$a.x, [int]$a.y, [bool]$a.smooth) }
      'down' { [UltronHands]::Down([string]$a.button) }
      'up' { [UltronHands]::Up([string]$a.button) }
      'click' {
        $hold = $null
        if ($a.hold) { $hold = [int[]]@($a.hold) }
        [UltronHands]::Click([string]$a.button, [int]$a.count, $hold)
      }
      'wheel' { [UltronHands]::Wheel([int]$a.dx, [int]$a.dy) }
      'keys' { [UltronHands]::Keys([int[]]@($a.vks)) }
      'text' { [UltronHands]::Text([string]$a.text) }
      'focus' { $raw = [UltronHands]::FocusJson() }
      'windows' { $raw = [UltronHands]::WindowsJson([int](Get-Arg $a 'max' 40)) }
      'focus_window' {
        $ok = [UltronHands]::FocusWindow([long]$a.hwnd)
        $raw = '{"ok":' + $(if ($ok) { 'true' } else { 'false' }) + ',"window":' + [UltronHands]::FocusJson() + '}'
      }
      'window_frame' {
        $mode = [string](Get-Arg $a 'mode' 'state')
        $title = [string](Get-Arg $a 'title' 'ULTRON')
        if ($mode -eq 'mini') {
          $w = [int](Get-Arg $a 'width' 0)
          $h = [int](Get-Arg $a 'height' 0)
          $t = [int](Get-Arg $a 'top' 0)
          $cw = [int](Get-Arg $a 'chromeW' 0)
          $ch = [int](Get-Arg $a 'chromeH' 0)
          $scale = [double](Get-Arg $a 'scale' 1)
          $radius = [int](Get-Arg $a 'radius' 30)
          $o = Get-Arg $a 'original' $null
          $has = $false
          $oL = 0; $oT = 0; $oR = 0; $oB = 0; $oStyle = 0; $oEx = 0; $oShow = 1
          $nL = 0; $nT = 0; $nR = 0; $nB = 0
          if ($null -ne $o) {
            $has = $true
            $oL = [int](Get-Arg $o 'left' 0)
            $oT = [int](Get-Arg $o 'top' 0)
            $oR = [int](Get-Arg $o 'right' 0)
            $oB = [int](Get-Arg $o 'bottom' 0)
            $oStyle = [int](Get-Arg $o 'style' 0)
            $oEx = [int](Get-Arg $o 'exStyle' 0)
            $oShow = [int](Get-Arg $o 'showCmd' 1)
            $nL = [int](Get-Arg $o 'normalLeft' 0)
            $nT = [int](Get-Arg $o 'normalTop' 0)
            $nR = [int](Get-Arg $o 'normalRight' 0)
            $nB = [int](Get-Arg $o 'normalBottom' 0)
          }
          $raw = [UltronHands]::WindowMini($title, $w, $h, $t, $cw, $ch, $scale, $radius, $has, $oL, $oT, $oR, $oB, $oStyle, $oEx, $oShow, $nL, $nT, $nR, $nB)
        } elseif ($mode -eq 'restore') {
          $o = Get-Arg $a 'original' $null
          $has = $false
          $oL = 0; $oT = 0; $oR = 0; $oB = 0; $oStyle = 0; $oEx = 0; $oShow = 1
          $nL = 0; $nT = 0; $nR = 0; $nB = 0
          if ($null -ne $o) {
            $has = $true
            $oL = [int](Get-Arg $o 'left' 0)
            $oT = [int](Get-Arg $o 'top' 0)
            $oR = [int](Get-Arg $o 'right' 0)
            $oB = [int](Get-Arg $o 'bottom' 0)
            $oStyle = [int](Get-Arg $o 'style' 0)
            $oEx = [int](Get-Arg $o 'exStyle' 0)
            $oShow = [int](Get-Arg $o 'showCmd' 1)
            $nL = [int](Get-Arg $o 'normalLeft' 0)
            $nT = [int](Get-Arg $o 'normalTop' 0)
            $nR = [int](Get-Arg $o 'normalRight' 0)
            $nB = [int](Get-Arg $o 'normalBottom' 0)
          }
          $raw = [UltronHands]::WindowRestore($title, $has, $oL, $oT, $oR, $oB, $oStyle, $oEx, $oShow, $nL, $nT, $nR, $nB)
        } elseif ($mode -eq 'state') {
          $raw = [UltronHands]::WindowState($title)
        } else {
          throw ('Unknown window_frame mode: ' + $mode)
        }
      }
      'uia' { $raw = [UltronUia]::Observe([int](Get-Arg $a 'max' 60), [bool](Get-Arg $a 'all' $false), [int](Get-Arg $a 'timeoutMs' 12000)) }
      'ocr' { $raw = Invoke-Ocr $a }
      default { throw ('Unknown command: ' + $req.cmd) }
    }
    if ($null -ne $raw) {
      $idText = if ($null -eq $id) { 'null' } else { [string][long]$id }
      $out = '{"id":' + $idText + ',"ok":true,"result":' + $raw + '}'
    } else {
      $out = @{ id = $id; ok = $true; result = $result } | ConvertTo-Json -Compress -Depth 6
    }
  } catch {
    # report the real reason, not PowerShell's 'Exception calling X with N arguments' wrapper
    $e = $_.Exception
    while ($null -ne $e.InnerException) { $e = $e.InnerException }
    $out = @{ id = $id; ok = $false; error = $e.Message } | ConvertTo-Json -Compress -Depth 6
  }
  [Console]::Out.WriteLine($out)
  [Console]::Out.Flush()
}
