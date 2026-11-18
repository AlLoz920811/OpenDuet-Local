"""Read-only Win32 inventory; rect/region use physical virtual-desktop pixels.

Windows MCP/UIA reports physical screen coordinates. An unaware Python process
would receive DPI-virtualized rectangles (for example half-size at 200% scaling),
making valid observed points appear outside the target window.
"""
import ctypes
from ctypes import wintypes
import json
from pathlib import Path

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
PER_MONITOR_AWARE_V2 = ctypes.c_void_p(-4)
user32.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
user32.SetProcessDpiAwarenessContext.restype = wintypes.BOOL
user32.SetThreadDpiAwarenessContext.argtypes = [ctypes.c_void_p]
user32.SetThreadDpiAwarenessContext.restype = ctypes.c_void_p
if not user32.SetProcessDpiAwarenessContext(PER_MONITOR_AWARE_V2):
    # ERROR_ACCESS_DENIED means an embedding runtime already fixed its process
    # awareness. Each inventory call still sets its current thread explicitly.
    error = ctypes.get_last_error()
    if error != 5:
        raise ctypes.WinError(error)
user32.GetForegroundWindow.restype = wintypes.HWND
user32.IsWindowVisible.argtypes = [wintypes.HWND]
user32.IsIconic.argtypes = [wintypes.HWND]
user32.IsZoomed.argtypes = [wintypes.HWND]
user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
kernel32.OpenProcess.restype = wintypes.HANDLE
kernel32.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
user32.EnumChildWindows.argtypes = [wintypes.HWND, callback_type, wintypes.LPARAM]
approved = {"calculatorapp.exe", "calculator.exe", "calc.exe", "notepad.exe", "mspaint.exe"}


def process_name(pid, processes):
    if pid in processes:
        return processes[pid]
    handle = kernel32.OpenProcess(0x1000, False, pid)
    name = ""
    if handle:
        try:
            path = ctypes.create_unicode_buffer(32768)
            size = wintypes.DWORD(len(path))
            if kernel32.QueryFullProcessImageNameW(handle, 0, path, ctypes.byref(size)):
                name = Path(path.value).name.lower()
        finally:
            kernel32.CloseHandle(handle)
    processes[pid] = name
    return name


def windows_inventory():
    """Return a fresh inventory without UI Automation or input injection."""
    if not user32.SetThreadDpiAwarenessContext(PER_MONITOR_AWARE_V2):
        raise ctypes.WinError(ctypes.get_last_error())
    foreground = user32.GetForegroundWindow()
    windows = []
    processes = {}
    screen = [user32.GetSystemMetrics(76), user32.GetSystemMetrics(77)]
    screen += [screen[0] + user32.GetSystemMetrics(78), screen[1] + user32.GetSystemMetrics(79)]

    def collect(hwnd, _):
        if not user32.IsWindowVisible(hwnd):
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        if not length:
            return True
        title = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, title, length + 1)
        class_name = ctypes.create_unicode_buffer(256)
        user32.GetClassNameW(hwnd, class_name, len(class_name))
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        exe = process_name(pid.value, processes)
        if not exe:
            return True
        rect = wintypes.RECT()
        if not user32.GetWindowRect(hwnd, ctypes.byref(rect)):
            return True
        app_pid = pid.value
        if exe == "applicationframehost.exe":
            # Bind UWP frames through an actual child process, never their caption.
            children = {}

            def child_process(child, _):
                child_pid = wintypes.DWORD()
                user32.GetWindowThreadProcessId(child, ctypes.byref(child_pid))
                child_exe = process_name(child_pid.value, processes)
                if child_exe in approved:
                    children[child_pid.value] = child_exe
                return True

            user32.EnumChildWindows(hwnd, callback_type(child_process), 0)
            if len(children) == 1:
                app_pid, exe = next(iter(children.items()))
        windows.append({"id": int(hwnd), "pid": app_pid, "exe": exe, "hostPid": pid.value,
                        "title": title.value, "className": class_name.value, "foreground": hwnd == foreground,
                        "minimized": bool(user32.IsIconic(hwnd)), "maximized": bool(user32.IsZoomed(hwnd)),
                        "rect": [rect.left, rect.top, rect.right, rect.bottom],
                        "region": [max(rect.left, screen[0]), max(rect.top, screen[1]),
                                   min(rect.right, screen[2]), min(rect.bottom, screen[3])]})
        return True

    user32.EnumWindows(callback_type(collect), 0)
    return windows


if __name__ == "__main__":
    print(json.dumps(windows_inventory(), ensure_ascii=True))
