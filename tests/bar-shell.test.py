#!/usr/bin/env python3
"""Integration tests for bin/before-sunset-bg-state lock handling and Service.qml in Quickshell."""

import json
import os
import pathlib
import shutil
import subprocess
import tempfile
import time
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent


class BarShellIntegrationTests(unittest.TestCase):
    def test_bg_state_reports_switching_while_theme_lock_held(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = pathlib.Path(tmp) / "home"
            xdg = pathlib.Path(tmp) / "xdg"
            (home / ".local/state/omarchy/current").mkdir(parents=True)
            xdg.mkdir()
            bg = home / "bg.png"
            bg.write_bytes(b"\x89PNG\r\n\x1a\n")
            (home / ".local/state/omarchy/current/background").symlink_to(bg)

            env = dict(os.environ, HOME=str(home), XDG_RUNTIME_DIR=str(xdg))
            lock_path = xdg / "omarchy-theme-set.lock"
            holder = subprocess.Popen(
                ["bash", "-c", f'exec 9>"{lock_path}"; flock 9; sleep 0.35']
            )
            try:
                time.sleep(0.08)
                during = json.loads(
                    subprocess.check_output(
                        [str(ROOT / "bin/before-sunset-bg-state")], env=env, text=True
                    )
                )
                self.assertEqual(during, {"switching": True})
            finally:
                holder.wait(timeout=5)

            after = json.loads(
                subprocess.check_output(
                    [str(ROOT / "bin/before-sunset-bg-state")], env=env, text=True
                )
            )
            self.assertEqual(after["file"], "bg.png")
            self.assertEqual(after["renderable"], True)
            self.assertTrue(after["fileId"].endswith(f":{bg}"))

    def test_service_qml_probes_wallpaper_and_capability_in_quickshell(self):
        if shutil.which("quickshell") is None:
            self.skipTest("quickshell is not installed")

        with tempfile.TemporaryDirectory() as tmp:
            home = pathlib.Path(tmp) / "home"
            xdg = pathlib.Path(tmp) / "xdg"
            (home / ".local/state/omarchy/current").mkdir(parents=True)
            (home / ".local/state/omarchy/settings").mkdir(parents=True)
            xdg.mkdir()
            bg = home / "bg.png"
            bg.write_bytes(b"\x89PNG\r\n\x1a\n")
            (home / ".local/state/omarchy/current/background").symlink_to(bg)
            (home / ".local/state/omarchy/current/theme.name").write_text("catppuccin-latte\n")

            harness = pathlib.Path(tmp) / "harness.qml"
            harness.write_text(
                f'''import QtQuick
import Quickshell
import "{ROOT.as_uri()}" as BS

ShellRoot {{
  BS.Service {{
    id: svc
    shell: ({{
      shellConfig: ({{ bar: {{ background: "glassy" }} }}),
      mutateShellConfig: function(fn) {{ return false }}
    }})
    Component.onCompleted: svc.probeBackground()
  }}
  Timer {{
    interval: 800
    running: true
    onTriggered: {{
      console.log("PROBE_RESULT:" + JSON.stringify({{
        renderable: svc.wallpaperRenderable,
        bg: svc.rememberedBackground("catppuccin-latte"),
        barBg: svc.barBackground,
        supportsBarBackground: svc.shellSupportsBarBackground
      }}))
      Qt.quit()
    }}
  }}
}}
'''
            )
            env = dict(
                os.environ,
                HOME=str(home),
                XDG_RUNTIME_DIR=str(xdg),
                QT_QPA_PLATFORM="offscreen",
            )
            res = subprocess.run(
                ["timeout", "5", "quickshell", "-p", str(harness)],
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0, res.stderr + res.stdout)
            self.assertNotIn("ReferenceError", res.stderr + res.stdout)
            marker = "PROBE_RESULT:"
            lines = [line for line in res.stdout.splitlines() if marker in line]
            self.assertEqual(len(lines), 1, res.stdout)
            payload = json.loads(lines[0].split(marker, 1)[1])
            self.assertEqual(payload, {
                "renderable": True,
                "bg": "bg.png",
                "barBg": "glassy",
                "supportsBarBackground": True,
            })


if __name__ == "__main__":
    unittest.main()
