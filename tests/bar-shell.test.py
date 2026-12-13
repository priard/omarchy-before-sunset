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

    def test_service_qml_malformed_confirmation_preserves_preference_and_releases_pending_id(self):
        if shutil.which("quickshell") is None:
            self.skipTest("quickshell is not installed")

        with tempfile.TemporaryDirectory() as tmp:
            home = pathlib.Path(tmp) / "home"
            xdg = pathlib.Path(tmp) / "xdg"
            bindir = pathlib.Path(tmp) / "bin"
            (home / ".config/omarchy").mkdir(parents=True)
            (home / ".local/state/omarchy/current").mkdir(parents=True)
            (home / ".local/state/omarchy/settings").mkdir(parents=True)
            xdg.mkdir()
            bindir.mkdir()

            bg = home / "bg.png"
            bg.write_bytes(b"\x89PNG\r\n\x1a\n")
            (home / ".local/state/omarchy/current/background").symlink_to(bg)
            (home / ".local/state/omarchy/current/theme.name").write_text("catppuccin-latte\n")
            shell_json = home / ".config/omarchy/shell.json"
            shell_json.write_text('{"bar":{"background":"none"}}')

            fake_bar = bindir / "omarchy-bar"
            fake_bar.write_text(
                "#!/bin/bash\n"
                'if [ "${1:-}" = "--help" ]; then\n'
                "  echo 'Usage: omarchy bar <command>'\n"
                "  echo '  background [opaque|glassy|none]'\n"
                "  exit 0\n"
                "fi\n"
                'if [ "${1:-}" = "background" ]; then\n'
                f'  printf \'{{"bar":{{"background":"%s"}}}}\' "$2" > "{shell_json}"\n'
                "fi\n"
                "exit 0\n"
            )
            fake_bar.chmod(0o755)

            harness = pathlib.Path(tmp) / "confirm_harness.qml"
            harness.write_text(
                f'''import QtQuick
import Quickshell
import Quickshell.Io
import "{ROOT.as_uri()}" as BS

ShellRoot {{
  id: harnessRoot
  property var mockBar: ({{ background: "none" }})
  property var afterLiveMalformed: null
  property var afterMalformed: null
  property var afterRecovery: null

  BS.Service {{
    id: svc
    shell: ({{
      shellConfig: ({{ bar: harnessRoot.mockBar }}),
      mutateShellConfig: function(fn) {{ return false }}
    }})
    Component.onCompleted: svc.probeBackground()
  }}

  Process {{
    id: writeMalformed
    command: ["bash", "-c", "printf '%s' '{{\\"bar\\":{{\\"background\\":[]}}}}' > '{shell_json}'"]
    onExited: svc.pushLiveBarState()
  }}

  Process {{
    id: writeValidClear
    command: ["bash", "-c", "printf '%s' '{{\\"bar\\":{{\\"background\\":\\"none\\"}}}}' > '{shell_json}'"]
    onExited: svc.pushLiveBarState()
  }}

  Timer {{
    interval: 350
    running: true
    onTriggered: svc.rememberBarBackground("catppuccin-latte", "glassy")
  }}

  Timer {{
    interval: 550
    running: true
    onTriggered: {{
      // Deliver valid Glassy snapshot in its own turn so Qt.callLater does not coalesce it away.
      harnessRoot.mockBar = ({{ background: "glassy" }})
    }}
  }}

  Timer {{
    interval: 650
    running: true
    onTriggered: {{
      // Now deliver malformed nested field {{ background: [] }} through the live shell API.
      harnessRoot.mockBar = ({{ background: [] }})
    }}
  }}

  Timer {{
    interval: 750
    running: true
    onTriggered: {{
      harnessRoot.afterLiveMalformed = {{
        remembered: svc.rememberedBarBackground("catppuccin-latte"),
        barBg: svc.barBackground
      }}
      harnessRoot.mockBar = ({{ background: "none" }})
      writeMalformed.running = true
    }}
  }}

  Timer {{
    interval: 1000
    running: true
    onTriggered: {{
      harnessRoot.afterMalformed = {{
        remembered: svc.rememberedBarBackground("catppuccin-latte"),
        pendingConfirmId: svc.barState.write.pendingConfirmId,
        barBg: svc.barBackground
      }}
      writeValidClear.running = true
    }}
  }}

  Timer {{
    interval: 1250
    running: true
    onTriggered: {{
      harnessRoot.afterRecovery = {{
        remembered: svc.rememberedBarBackground("catppuccin-latte"),
        pendingConfirmId: svc.barState.write.pendingConfirmId,
        barBg: svc.barBackground
      }}
      console.log("CONFIRM_RESULT:" + JSON.stringify({{
        afterLiveMalformed: harnessRoot.afterLiveMalformed,
        afterMalformed: harnessRoot.afterMalformed,
        afterRecovery: harnessRoot.afterRecovery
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
                PATH=f"{bindir}:{os.environ.get('PATH', '')}",
            )
            res = subprocess.run(
                ["timeout", "5", "quickshell", "-p", str(harness)],
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0, msg=f"stderr={res.stderr}\nstdout={res.stdout}")
            self.assertNotIn("ReferenceError", res.stderr + res.stdout)
            lines = [line for line in res.stdout.splitlines() if "CONFIRM_RESULT:" in line]
            self.assertEqual(len(lines), 1, msg=f"Missing CONFIRM_RESULT in:\n{res.stdout}")
            payload = json.loads(lines[0].split("CONFIRM_RESULT:", 1)[1])
            self.assertEqual(
                payload,
                {
                    "afterLiveMalformed": {
                        "remembered": "glassy",
                        "barBg": "glassy",
                    },
                    "afterMalformed": {
                        "remembered": "glassy",
                        "pendingConfirmId": 0,
                        "barBg": "glassy",
                    },
                    "afterRecovery": {
                        "remembered": "none",
                        "pendingConfirmId": 0,
                        "barBg": "none",
                    },
                },
            )

    def test_service_qml_concurrent_dirty_and_queued_failed_confirm_reads_complete(self):
        if shutil.which("quickshell") is None:
            self.skipTest("quickshell is not installed")

        with tempfile.TemporaryDirectory() as tmp:
            home = pathlib.Path(tmp) / "home"
            xdg = pathlib.Path(tmp) / "xdg"
            bindir = pathlib.Path(tmp) / "bin"
            (home / ".config/omarchy").mkdir(parents=True)
            (home / ".local/state/omarchy/current").mkdir(parents=True)
            (home / ".local/state/omarchy/settings").mkdir(parents=True)
            xdg.mkdir()
            bindir.mkdir()

            bg = home / "bg.png"
            bg.write_bytes(b"\x89PNG\r\n\x1a\n")
            (home / ".local/state/omarchy/current/background").symlink_to(bg)
            (home / ".local/state/omarchy/current/theme.name").write_text("catppuccin-latte\n")
            shell_json = home / ".config/omarchy/shell.json"
            shell_json.write_text('{"bar":{"background":"none"}}')

            fake_bar = bindir / "omarchy-bar"
            fake_bar.write_text(
                "#!/bin/bash\n"
                'if [ "${1:-}" = "--help" ]; then\n'
                "  echo 'Usage: omarchy bar <command>'\n"
                "  echo '  background [opaque|glassy|none]'\n"
                "  exit 0\n"
                "fi\n"
                'if [ "${1:-}" = "background" ]; then\n'
                f'  printf \'{{"bar":{{"background":"%s"}}}}\' "$2" > "{shell_json}"\n'
                "fi\n"
                "exit 0\n"
            )
            fake_bar.chmod(0o755)

            harness = pathlib.Path(tmp) / "concurrent_harness.qml"
            harness.write_text(
                f'''import QtQuick
import Quickshell
import Quickshell.Io
import "{ROOT.as_uri()}" as BS

ShellRoot {{
  id: harnessRoot
  property var afterDirtyBurst: null
  property var afterQueuedFailure: null
  property var afterQueuedSuccess: null

  BS.Service {{
    id: svc
    shell: ({{
      shellConfig: ({{ bar: ({{ background: "none" }}) }}),
      mutateShellConfig: function(fn) {{ return false }}
    }})
    Component.onCompleted: svc.probeBackground()
  }}

  Process {{
    id: removeShellJson
    command: ["rm", "-f", "{shell_json}"]
    onExited: {{
      svc.startConfirmRead(901)
      svc.startConfirmRead(902)
    }}
  }}

  Process {{
    id: restoreShellJson
    command: ["bash", "-c", "printf '%s' '{{\\"bar\\":{{\\"background\\":\\"none\\"}}}}' > '{shell_json}'"]
    onExited: {{
      // Start an unrelated in-flight read first, then immediately issue a real reducer confirmation
      // so the real confirmation enters queuedConfirmId and must execute to confirm Clear.
      svc.startConfirmRead(903)
      svc.pushLiveBarState()
    }}
  }}

  Timer {{
    interval: 350
    running: true
    onTriggered: svc.rememberBarBackground("catppuccin-latte", "glassy")
  }}

  Timer {{
    interval: 650
    running: true
    onTriggered: {{
      // Two rapid notifications trigger confirmDirty and chain reload() from onLoaded.
      svc.pushLiveBarState()
      svc.pushLiveBarState()
    }}
  }}

  Timer {{
    interval: 900
    running: true
    onTriggered: {{
      harnessRoot.afterDirtyBurst = {{
        pendingConfirmId: svc.barState.write.pendingConfirmId,
        confirmReadRunning: svc.confirmReadRunning,
        remembered: svc.rememberedBarBackground("catppuccin-latte")
      }}
      removeShellJson.running = true
    }}
  }}

  Timer {{
    interval: 1150
    running: true
    onTriggered: {{
      harnessRoot.afterQueuedFailure = {{
        confirmReadRunning: svc.confirmReadRunning,
        loadingConfirmId: svc.loadingConfirmId,
        queuedConfirmId: svc.queuedConfirmId
      }}
      restoreShellJson.running = true
    }}
  }}

  Timer {{
    interval: 1400
    running: true
    onTriggered: {{
      harnessRoot.afterQueuedSuccess = {{
        pendingConfirmId: svc.barState.write.pendingConfirmId,
        confirmReadRunning: svc.confirmReadRunning,
        loadingConfirmId: svc.loadingConfirmId,
        queuedConfirmId: svc.queuedConfirmId,
        remembered: svc.rememberedBarBackground("catppuccin-latte"),
        barBg: svc.barBackground
      }}
      console.log("CONCURRENT_RESULT:" + JSON.stringify({{
        afterDirtyBurst: harnessRoot.afterDirtyBurst,
        afterQueuedFailure: harnessRoot.afterQueuedFailure,
        afterQueuedSuccess: harnessRoot.afterQueuedSuccess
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
                PATH=f"{bindir}:{os.environ.get('PATH', '')}",
            )
            res = subprocess.run(
                ["timeout", "5", "quickshell", "-p", str(harness)],
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0, msg=f"stderr={res.stderr}\nstdout={res.stdout}")
            self.assertNotIn("ReferenceError", res.stderr + res.stdout)
            lines = [line for line in res.stdout.splitlines() if "CONCURRENT_RESULT:" in line]
            self.assertEqual(len(lines), 1, msg=f"Missing CONCURRENT_RESULT in:\n{res.stdout}")
            payload = json.loads(lines[0].split("CONCURRENT_RESULT:", 1)[1])
            self.assertEqual(
                payload,
                {
                    "afterDirtyBurst": {
                        "pendingConfirmId": 0,
                        "confirmReadRunning": False,
                        "remembered": "glassy",
                    },
                    "afterQueuedFailure": {
                        "confirmReadRunning": False,
                        "loadingConfirmId": 0,
                        "queuedConfirmId": 0,
                    },
                    "afterQueuedSuccess": {
                        "pendingConfirmId": 0,
                        "confirmReadRunning": False,
                        "loadingConfirmId": 0,
                        "queuedConfirmId": 0,
                        "remembered": "none",
                        "barBg": "none",
                    },
                },
            )


if __name__ == "__main__":
    unittest.main()
