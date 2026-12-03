"""Synthetic discovery tests: no UIA, native inventory or input is invoked."""
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest

PLUGIN_DIR = Path(__file__).resolve().parents[1] / "src" / "plugins"
spec = importlib.util.spec_from_file_location(
    "scoped_windows_server", PLUGIN_DIR / "windows-desktop-server.py",
)
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


def row(identifier, executable, **extra):
    return {
        "id": identifier, "pid": 100 + identifier, "exe": executable,
        "title": f"Prueba {identifier}", "className": "Notepad",
        "foreground": False, "rect": [0, 0, 500, 400], **extra,
    }


class NoUIABase:
    def get_controls_handles(self, *args):
        raise AssertionError("Base UIA discovery must not run")

    get_windows = get_controls_handles
    get_active_window = get_controls_handles

    def type(self):
        return "official action inherited"

    def get_state(self):
        windows, _ = self.get_windows(self.get_controls_handles())
        return [window.handle for window in windows]


class ScopedDiscoveryTests(unittest.TestCase):
    def setUp(self):
        self.rows = [
            row(1, "notepad.exe", foreground=True),
            row(2, "mspaint.exe", minimized=True),
            row(3, "powershell.exe"),
            row(4, "Codex.exe"),
            row(5, "notepad.exe", className="#32770"),
            row(6, "notepad.exe", title="Guardar como"),
            row(7, "applicationframehost.exe", title="Calculadora"),
        ]
        status = SimpleNamespace(MINIMIZED="min", MAXIMIZED="max", NORMAL="normal")
        scoped = server.scoped_desktop_class(
            NoUIABase, SimpleNamespace, status, SimpleNamespace, lambda: self.rows,
        )
        self.desktop = scoped()

    def test_discovery_excludes_other_apps_and_dialogs_before_uia(self):
        self.assertEqual(self.desktop.get_controls_handles(), {1, 2})
        windows, handles = self.desktop.get_windows()
        self.assertEqual(handles, {1, 2})
        self.assertEqual(windows[1].status, "min")
        self.assertIs(self.desktop.get_active_window(windows), windows[0])
        self.assertEqual(self.desktop.type(), "official action inherited")

    def test_caller_cannot_add_unapproved_windows_or_expand_an_empty_set(self):
        self.assertEqual(self.desktop.get_windows(set()), ([], set()))
        windows, handles = self.desktop.get_windows({2, 3, 4})
        self.assertEqual(handles, {2})
        self.assertEqual([window.handle for window in windows], [2])

    def test_unapproved_or_ambiguous_foreground_is_not_returned(self):
        self.rows[0]["foreground"] = False
        self.rows[3]["foreground"] = True
        self.assertIsNone(self.desktop.get_active_window())
        self.rows[0]["foreground"] = True
        self.rows[1]["foreground"] = True
        self.assertIsNone(self.desktop.get_active_window())

    def test_a_changed_native_identity_does_not_reuse_a_cached_window(self):
        windows, _ = self.desktop.get_windows()
        self.rows[0]["pid"] = 999
        self.assertIsNone(self.desktop.get_active_window(windows))

    def test_physical_coordinates_are_preserved_without_dpi_rescaling(self):
        self.rows[0]["rect"] = [490, 490, 2668, 1330]
        windows, _ = self.desktop.get_windows()
        box = windows[0].bounding_box
        self.assertEqual((box.left, box.top, box.right, box.bottom), (490, 490, 2668, 1330))
        self.assertEqual((box.width, box.height), (2178, 840))
        self.assertTrue(box.left < 1579 < box.right and box.top < 946 < box.bottom)

    def test_installed_app_capture_only_traverses_the_foreground_window(self):
        self.rows[0]["foreground"] = False
        for i, (exe, class_name) in enumerate(server.APP_WINDOW_CLASSES.items(), 8):
            self.rows.append(row(i, exe, className=class_name, foreground=True))
            self.rows.append(row(i + 10, exe, className="#32770"))
            self.assertEqual(self.desktop.get_state(), [i])
            self.assertIn(1, self.desktop.get_controls_handles())
            self.assertNotIn(i + 10, self.desktop.get_controls_handles())
            self.rows[-2]["foreground"] = False

    def test_focus_lookup_finds_exact_authorized_title_when_foreground_is_unrelated(self):
        self.rows[0]["foreground"] = False
        self.rows[3]["foreground"] = True
        self.assertEqual(self.desktop._find_window_by_name("Prueba 1")[0].handle, 1)
        self.assertIsNone(self.desktop._find_window_by_name("Prueba 4")[0])
        self.rows.append(row(8, "winword.exe", title="Prueba 1", className="OpusApp"))
        self.assertIsNone(self.desktop._find_window_by_name("Prueba 1")[0])


if __name__ == "__main__":
    unittest.main()
