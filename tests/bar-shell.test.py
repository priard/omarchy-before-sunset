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


def run_service_in_quickshell(bar_config_qml, extra_bin_dir=None, wait_ms=900):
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
      shellConfig: ({{ bar: {bar_config_qml} }}),
      mutateShellConfig: function(fn) {{ return false }}
    }})
    Component.onCompleted: svc.probeBackground()
  }}
  Timer {{
    interval: {wait_ms}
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
        if extra_bin_dir is not None:
            env["PATH"] = f"{extra_bin_dir}:{env.get('PATH', '')}"
        res = subprocess.run(
            ["timeout", "5", "quickshell", "-p", str(harness)],
            env=env,
            capture_output=True,
            text=True,
        )
        if res.returncode != 0:
            raise AssertionError(f"quickshell exited {res.returncode}: {res.stderr}\n{res.stdout}")
        if "ReferenceError" in res.stderr or "ReferenceError" in res.stdout:
            raise AssertionError(f"ReferenceError in quickshell output:\n{res.stderr}\n{res.stdout}")
        marker = "PROBE_RESULT:"
        lines = [line for line in res.stdout.splitlines() if marker in line]
        if len(lines) != 1:
            raise AssertionError(f"Missing PROBE_RESULT in:\n{res.stdout}")
        return json.loads(lines[0].split(marker, 1)[1])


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
            (home / ".local/state/omarchy/current/theme.name").write_text("Tokyo Night\n")

            env = dict(os.environ, HOME=str(home), XDG_RUNTIME_DIR=str(xdg))
            lock_path = xdg / "omarchy-theme-set.lock"
            ready_path = pathlib.Path(tmp) / "locked"
            release_path = pathlib.Path(tmp) / "release"
            holder = subprocess.Popen(
                [
                    "bash",
                    "-c",
                    f'exec 9>"{lock_path}"; flock 9; touch "{ready_path}"; '
                    f'while [ ! -e "{release_path}" ]; do sleep 0.02; done',
                ]
            )
            try:
                deadline = time.monotonic() + 2.0
                while not ready_path.exists():
                    if time.monotonic() >= deadline:
                        self.fail("timed out waiting for theme lock holder")
                    time.sleep(0.01)

                during = json.loads(
                    subprocess.check_output(
                        [str(ROOT / "bin/before-sunset-bg-state")], env=env, text=True
                    )
                )
                self.assertEqual(during, {"switching": True})
            finally:
                release_path.touch()
                holder.wait(timeout=5)

            after = json.loads(
                subprocess.check_output(
                    [str(ROOT / "bin/before-sunset-bg-state")], env=env, text=True
                )
            )
            self.assertEqual(after["file"], "bg.png")
            self.assertEqual(after["theme"], "tokyo-night")
            self.assertEqual(after["renderable"], True)
            self.assertTrue(after["fileId"].endswith(f":{bg}"))

    def test_service_qml_probes_wallpaper_and_modern_capability_without_bg_key(self):
        if shutil.which("quickshell") is None:
            self.skipTest("quickshell is not installed")

        # Legacy config shape ({ transparent: true }) ensures modern capability comes
        # from the omarchy-bar --help probe rather than bar.background inference.
        payload = run_service_in_quickshell("({ transparent: true })")
        self.assertEqual(
            payload,
            {
                "renderable": True,
                "bg": "bg.png",
                "barBg": "none",
                "supportsBarBackground": True,
            },
        )

    def test_service_qml_delayed_legacy_probe_redecodes_conflicting_keys(self):
        if shutil.which("quickshell") is None:
            self.skipTest("quickshell is not installed")

        with tempfile.TemporaryDirectory() as bindir:
            fake_bar = pathlib.Path(bindir) / "omarchy-bar"
            fake_bar.write_text(
                "#!/bin/bash\nsleep 0.1\necho 'Usage: omarchy bar <command>'\necho '  transparent [true|false]'\n"
            )
            fake_bar.chmod(0o755)
            payload = run_service_in_quickshell(
                '({ background: "glassy", transparent: true })',
                extra_bin_dir=bindir,
                wait_ms=1000,
            )
            self.assertEqual(
                payload,
                {
                    "renderable": True,
                    "bg": "bg.png",
                    "barBg": "none",
                    "supportsBarBackground": False,
                },
            )


if __name__ == "__main__":
    unittest.main()
