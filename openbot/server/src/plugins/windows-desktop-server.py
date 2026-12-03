"""Run official Windows MCP with Win32-scoped discovery before any UIA traversal.

Use the base interpreter from the tool venv's pyvenv.cfg, rather than the Windows
venv/console launchers. The stdio child PID then belongs to the actual Python
server and can be terminated without orphaning a blocked UIA process. No installed
package is modified; official actions and intervention controls stay in charge.
"""
from __future__ import annotations

import argparse
from contextvars import ContextVar
import importlib.util
from pathlib import Path
import re
import site

APP_EXECUTABLES = frozenset({
    "calculatorapp.exe", "calculator.exe", "calc.exe", "notepad.exe", "mspaint.exe",
})
APP_WINDOW_CLASSES = {
    "winword.exe": "OpusApp",
    "excel.exe": "XLMAIN",
    "chrome.exe": "Chrome_WidgetWin_1",
    "code.exe": "Chrome_WidgetWin_1",
}
BLOCKED_TITLE = re.compile(
    r"sign.?in|iniciar sesi[oó]n|password|contrase[nñ]a|guardar como|save as|abrir archivo|open file",
    re.IGNORECASE,
)
TOOLS = "App,Snapshot,Click,Type,Shortcut,Scroll"
SERVER_ARGS = ["serve", "--transport", "stdio", "--tools", TOOLS]


def authorized_inventory(rows):
    """Filter process identity and dialogs before asking any UIA provider."""
    return [row for row in rows if (
        (row["exe"].lower() in APP_EXECUTABLES
         or (row["exe"].lower() in APP_WINDOW_CLASSES
             and APP_WINDOW_CLASSES[row["exe"].lower()] == row.get("className")))
        and row.get("className") != "#32770"
        and row["title"].strip()
        and not BLOCKED_TITLE.search(row["title"])
    )]


def scoped_desktop_class(base, window_type, status_type, box_type, inventory):
    """Dependency injection keeps scope regressions independent of a real desktop."""
    capture_window = ContextVar("openduet_capture_window", default=None)

    class ScopedDesktop(base):
        def _scoped_rows(self):
            identity = capture_window.get()
            return [row for row in authorized_inventory(inventory()) if (
                identity is None or identity == (row["id"], row["pid"])
            )]

        def get_state(self, *args, **kwargs):
            rows = [row for row in self._scoped_rows() if row["foreground"]]
            if len(rows) != 1:
                raise ValueError("The foreground Windows application is outside the authorized scope")
            row = rows[0]
            token = capture_window.set((row["id"], row["pid"]))
            try:
                return super().get_state(*args, **kwargs)
            finally:
                capture_window.reset(token)

        def _find_window_by_name(self, name, refresh_state=False):
            # Switching must find the target in the Win32 inventory even when
            # the foreground application is outside the accessibility scope.
            rows = [row for row in self._scoped_rows() if row["title"] == name]
            if len(rows) != 1:
                return None, "The authorized window title is missing or ambiguous"
            return self._window(rows[0]), ""

        @staticmethod
        def _window(row, depth=0):
            left, top, right, bottom = row["rect"]
            status = (status_type.MINIMIZED if row.get("minimized") else
                      status_type.MAXIMIZED if row.get("maximized") else status_type.NORMAL)
            return window_type(
                name=row["title"], is_browser=False, depth=depth, status=status,
                bounding_box=box_type(left=left, top=top, right=right, bottom=bottom,
                                     width=right - left, height=bottom - top),
                handle=row["id"], process_id=row["pid"],
            )

        def get_controls_handles(self, optimized=False):
            return {row["id"] for row in self._scoped_rows()}

        def get_windows(self, controls_handles=None):
            rows = self._scoped_rows()
            if controls_handles is not None:
                rows = [row for row in rows if row["id"] in controls_handles]
            windows = [self._window(row, depth) for depth, row in enumerate(rows)]
            return windows, {window.handle for window in windows}

        def get_active_window(self, windows=None):
            rows = [row for row in self._scoped_rows() if row["foreground"]]
            if len(rows) != 1:
                return None
            row = rows[0]
            if windows is not None:
                # Reuse the same value object so Desktop.get_state removes it
                # from its other-window list without duplicating the UIA walk.
                matches = [window for window in windows if (
                    window.handle == row["id"] and window.process_id == row["pid"]
                    and window.name == row["title"]
                )]
                return matches[0] if len(matches) == 1 else None
            return self._window(row)

    return ScopedDesktop


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site-packages", required=True)
    options, server_args = parser.parse_known_args()
    if server_args and server_args != SERVER_ARGS:
        parser.error("Only the scoped stdio server and its reviewed tools are supported")
    packages = Path(options.site_packages).resolve(strict=True)
    if not (packages / "windows_mcp").is_dir():
        parser.error("--site-packages must contain the installed windows_mcp package")
    # Also processes pywin32.pth; PYTHONPATH alone misses its DLL bootstrap.
    site.addsitedir(str(packages))
    from importlib.metadata import version
    if version("windows-mcp") != "0.8.8":
        raise RuntimeError("The scoped desktop adapter requires windows-mcp 0.8.8")

    state_path = Path(__file__).with_name("windows-desktop-state.py")
    spec = importlib.util.spec_from_file_location("openduet_windows_state", state_path)
    state = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(state)
    import windows_mcp.desktop.service as desktop_service
    from windows_mcp.desktop.views import Window, Status
    from windows_mcp.tree.views import BoundingBox
    desktop_service.Desktop = scoped_desktop_class(
        desktop_service.Desktop, Window, Status, BoundingBox, state.windows_inventory,
    )
    # The official lifespan, middleware, user-intervention controller and tool
    # implementations are unchanged. Only discovery avoids unrelated providers.
    from windows_mcp.__main__ import main as official_main
    official_main(args=SERVER_ARGS)


if __name__ == "__main__":
    main()
