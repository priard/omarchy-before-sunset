#!/usr/bin/env python3
"""Integration tests for bin/before-sunset-bg-state lock handling and Service.qml in Quickshell."""

import json
import os
import pathlib
import shutil
import socket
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


FAKE_BAR = r"""#!/bin/bash
if [ "${1:-}" = "--help" ]; then
  echo 'Usage: omarchy bar <command>'
  echo '  background [opaque|glassy|none]'
elif [ "${1:-}" = "background" ]; then
  sleep 0.13
  printf '{"bar":{"background":"%s"}}' "$2" > "$HOME/.config/omarchy/shell.json"
fi
"""

COUNTING_FLOCK = r"""#!/bin/bash
LC_NUMERIC=C
echo "$EPOCHREALTIME" >> "$HOME/probes"
exec /usr/bin/flock "$@"
"""

# Whether Qt can decode HEIC depends on the machine, so decide it by name.
HEIC_UNDECODABLE = r"""#!/bin/bash
"$(dirname "$0")/real-bg-state" | jq 'if (.file // "") | endswith(".heic") then .renderable = false else . end'
"""


@unittest.skipIf(shutil.which("quickshell") is None, "quickshell is not installed")
class ReviewRegressionTests(unittest.TestCase):
    """Runs Service.qml offscreen; `steps` are (ms, QML statement) pairs."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = pathlib.Path(tmp.name)
        self.home = self.tmp / "home"
        self.current = self.home / ".local/state/omarchy/current"
        self.memory = self.home / ".local/state/omarchy/settings/before-sunset.json"
        self.shell_json = self.home / ".config/omarchy/shell.json"
        for directory in (self.current, self.memory.parent, self.shell_json.parent):
            directory.mkdir(parents=True)
        for name in ("xdg", "bin"):
            (self.tmp / name).mkdir()
        self.script(self.tmp / "bin/omarchy-bar", FAKE_BAR)
        for image in ("bg.png", "next.png", "bad.heic"):
            (self.home / image).write_bytes(b"\x89PNG\r\n\x1a\n")
        self.wallpaper("bg.png")
        (self.current / "theme.name").write_text("day\n")

    def script(self, path, text):
        path.write_text(text)
        path.chmod(0o755)

    def wallpaper(self, name):
        (self.current / "background").symlink_to(self.home / name)

    def link(self, name):
        return f"ln -sfn '{self.home / name}' '{self.current}/background'"

    def run_steps(self, background, steps, wait_ms, plugin=ROOT):
        self.shell_json.write_text(json.dumps({"bar": {"background": background}}))
        timers = "\n".join(
            f"  Timer {{ interval: {ms}; running: true; onTriggered: {{ {statement} }} }}"
            for ms, statement in steps
        )
        harness = self.tmp / "harness.qml"
        harness.write_text(
            f"""import QtQuick
import Quickshell
import Quickshell.Io
import "{plugin.as_uri()}" as BS

ShellRoot {{
  id: harness
  property var bar: ({{ background: "{background}" }})
  function sh(script) {{ Quickshell.execDetached(["bash", "-c", script]) }}
  BS.Service {{
    id: svc
    shell: ({{ shellConfig: ({{ bar: harness.bar }}), mutateShellConfig: function(fn) {{ return false }} }})
    Component.onCompleted: svc.probeBackground()
  }}
{timers}
  Timer {{ interval: {wait_ms}; running: true; onTriggered: Qt.quit() }}
}}
"""
        )
        env = dict(
            os.environ,
            HOME=str(self.home),
            XDG_RUNTIME_DIR=str(self.tmp / "xdg"),
            QT_QPA_PLATFORM="offscreen",
            PATH=f"{self.tmp / 'bin'}:{os.environ.get('PATH', '')}",
        )
        res = subprocess.run(
            ["timeout", "8", "quickshell", "-p", str(harness)], env=env, capture_output=True, text=True
        )
        self.assertEqual(res.returncode, 0, msg=res.stderr + res.stdout)
        self.assertNotRegex(res.stderr + res.stdout, "ReferenceError|TypeError")

    def saved(self):
        return json.loads(self.memory.read_text())

    def disk_bar(self):
        return json.loads(self.shell_json.read_text())["bar"]["background"]

    def test_recovered_glassy_wins_over_fallback_captured_during_failed_read(self):
        plugin = self.tmp / "plugin"
        shutil.copytree(ROOT, plugin, ignore=shutil.ignore_patterns(".git", "docs"))
        (plugin / "bin/before-sunset-bg-state").rename(plugin / "bin/real-bg-state")
        self.script(plugin / "bin/before-sunset-bg-state", HEIC_UNDECODABLE)
        (self.current / "background").unlink()
        self.wallpaper("bad.heic")
        self.memory.write_text("")
        recovered = self.tmp / "recovered.json"
        recovered.write_text(
            json.dumps(
                {
                    "version": 1,
                    "backgrounds": {"day": "bad.heic"},
                    "transparency": {"day": "glassy", "night": True},
                }
            )
        )
        failed = self.tmp / "read-failed"
        self.run_steps(
            "opaque",
            [
                (450, f"if (svc.barState.memoryState === 'failed') harness.sh(\"touch '{failed}'\")"),
                (500, f"harness.sh(\"cat '{recovered}' > '{self.memory}'\")"),
                (1000, f'harness.sh("{self.link("bg.png")}")'),
            ],
            1700,
            plugin,
        )
        self.assertTrue(failed.exists(), "the first memory read was expected to fail")
        self.assertEqual(self.saved()["transparency"]["day"], "glassy")
        self.assertEqual(self.disk_bar(), "glassy")

    def test_late_glassy_notification_keeps_quick_return_to_clear(self):
        self.run_steps(
            "none",
            [
                (400, 'svc.rememberBarBackground("day", "glassy")'),
                (435, 'svc.rememberBarBackground("day", "none")'),
                (1100, 'harness.bar = ({ background: "glassy" })'),
            ],
            1500,
        )
        self.assertEqual(self.disk_bar(), "none")
        self.assertEqual(self.saved()["transparency"]["day"], "none")

    def test_refused_theme_name_stops_probing_and_a_valid_switch_resumes(self):
        self.script(self.tmp / "bin/flock", COUNTING_FLOCK)
        rejected_at = 500
        self.run_steps(
            "none",
            [
                (rejected_at, f"harness.sh(\"echo Łódź > '{self.current}/theme.name'; {self.link('next.png')}\")"),
                (1500, 'harness.sh("touch $HOME/quiet-from")'),
                (2500, "harness.sh(\"touch $HOME/quiet-to; echo night > '%s/theme.name'; %s\")"
                 % (self.current, self.link("bg.png"))),
            ],
            3100,
        )
        start, end = ((self.home / name).stat().st_mtime for name in ("quiet-from", "quiet-to"))
        probes = [float(line) for line in (self.home / "probes").read_text().split()]
        self.assertEqual([p for p in probes if start < p < end], [])
        self.assertEqual(self.saved()["backgrounds"], {"day": "bg.png", "night": "bg.png"})

    def test_returning_to_the_same_theme_after_a_refused_name_records_its_wallpaper(self):
        self.run_steps(
            "none",
            [
                (500, f"harness.sh(\"echo Łódź > '{self.current}/theme.name'\")"),
                (900, f'harness.sh("{self.link("next.png")}")'),
                (1300, f"harness.sh(\"echo day > '{self.current}/theme.name'\")"),
            ],
            1800,
        )
        self.assertEqual(self.saved()["backgrounds"], {"day": "next.png"})

    def test_retry_after_failed_rollback_keeps_glassy(self):
        count_file = self.tmp / "bar-calls"
        count_file.write_text("0")
        self.script(
            self.tmp / "bin/omarchy-bar",
            f"""#!/bin/bash
if [ "${{1:-}}" = "--help" ]; then
  echo 'Usage: omarchy bar <command>'
  echo '  background [opaque|glassy|none]'
elif [ "${{1:-}}" = "background" ]; then
  n=$(($(cat "{count_file}") + 1))
  echo "$n" > "{count_file}"
  if [ "$n" = "1" ]; then
    printf '{{"bar":{{"background":"%s"}}}}' "$2" > "{self.shell_json}"
    printf '{{"bar":{{"background":"none"}}}}' > "{self.shell_json}"
    exit 1
  fi
  sleep 0.13
  printf '{{"bar":{{"background":"%s"}}}}' "$2" > "{self.shell_json}"
fi
""",
        )
        self.run_steps(
            "none",
            [
                (400, 'svc.rememberBarBackground("day", "glassy")'),
                (550, 'svc.rememberBarBackground("day", "glassy")'),
                (610, 'harness.bar = ({ background: "glassy" })'),
                (900, 'harness.bar = ({ background: "none" })'),
            ],
            1400,
        )
        self.assertEqual(self.disk_bar(), "glassy")
        self.assertEqual(self.saved()["transparency"]["day"], "glassy")

    def test_clear_then_failed_glassy_rollback_keeps_glassy(self):
        self.script(
            self.tmp / "bin/omarchy-bar",
            f"""#!/bin/bash
if [ "${{1:-}}" = "--help" ]; then
  echo 'Usage: omarchy bar <command>'
  echo '  background [opaque|glassy|none]'
elif [ "${{1:-}}" = "background" ]; then
  sleep 0.12
  if [ "$2" = "none" ]; then
    printf '{{"bar":{{"background":"none"}}}}' > "{self.shell_json}"
    exit 0
  fi
  printf '{{"bar":{{"background":"glassy"}}}}' > "{self.shell_json}"
  printf '{{"bar":{{"background":"none"}}}}' > "{self.shell_json}"
  exit 1
fi
""",
        )
        self.run_steps(
            "glassy",
            [
                (400, 'svc.rememberBarBackground("day", "none")'),
                (435, 'svc.rememberBarBackground("day", "glassy")'),
                (900, 'harness.bar = ({ background: "none" })'),
                (980, 'harness.bar = ({ background: "glassy" })'),
                (1060, 'harness.bar = ({ background: "none" })'),
            ],
            1500,
        )
        self.assertEqual(self.disk_bar(), "none")
        self.assertEqual(self.saved()["transparency"]["day"], "glassy")

    def test_apply_uses_atomic_theme_backgrounds_on_modern_omarchy(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = pathlib.Path(tmp)
            home = tmp / "home"
            bindir = tmp / "bin"
            log = tmp / "calls.log"
            theme_bg = home / ".config/omarchy/themes/spacedock-light/backgrounds"
            user_bg = home / ".config/omarchy/backgrounds/spacedock-light"
            state_dir = home / ".local/state/omarchy/theme-backgrounds"
            current = home / ".local/state/omarchy/current"
            for d in (theme_bg, user_bg, state_dir, current, bindir):
                d.mkdir(parents=True)
            (theme_bg / "1-horizon.webp").write_bytes(b"RIFF")
            (user_bg / "custom.png").write_bytes(b"\x89PNG")
            (current / "theme.name").write_text("spacedock-dark\n")

            # Fake Omarchy 4.6+ omarchy-theme-set supporting THEME_BACKGROUND_STATE_PATH.
            fake_set = bindir / "omarchy-theme-set"
            fake_set.write_text(
                f"""#!/bin/bash
# THEME_BACKGROUND_STATE_PATH="$HOME/.local/state/omarchy/theme-backgrounds"
echo "theme-set skip=${{OMARCHY_THEME_SKIP_BACKGROUND:-0}} $*" >> "{log}"
"""
            )
            fake_set.chmod(0o755)
            fake_bg = bindir / "omarchy-theme-bg-set"
            fake_bg.write_text(f'#!/bin/bash\necho "bg-set $*" >> "{log}"\n')
            fake_bg.chmod(0o755)

            env = dict(os.environ, HOME=str(home), PATH=f"{bindir}:{os.environ.get('PATH', '')}")

            # Theme-owned wallpaper: stages via current/theme/backgrounds/<file>, no SKIP_BACKGROUND, no bg-set.
            subprocess.check_call(
                [str(ROOT / "bin/before-sunset-apply"), "spacedock-light", "1-horizon.webp"],
                env=env,
            )
            self.assertEqual(
                (state_dir / "spacedock-light").read_text().strip(),
                f"{home}/.local/state/omarchy/current/theme/backgrounds/1-horizon.webp",
            )
            self.assertEqual(log.read_text().splitlines(), ["theme-set skip=0 spacedock-light"])

            # User-added wallpaper keeps its stable ~/.config/omarchy/backgrounds/<theme>/ path.
            log.write_text("")
            subprocess.check_call(
                [str(ROOT / "bin/before-sunset-apply"), "spacedock-light", "custom.png"],
                env=env,
            )
            self.assertEqual(
                (state_dir / "spacedock-light").read_text().strip(),
                f"{user_bg}/custom.png",
            )
            self.assertEqual(log.read_text().splitlines(), ["theme-set skip=0 spacedock-light"])

            # Poisoned state file from another theme is removed when no remembered wallpaper is given.
            (state_dir / "spacedock-light").write_text(
                f"{home}/.config/omarchy/themes/spacedock-dark/backgrounds/1-horizon.webp\n"
            )
            log.write_text("")
            subprocess.check_call(
                [str(ROOT / "bin/before-sunset-apply"), "spacedock-light", ""],
                env=env,
            )
            self.assertFalse((state_dir / "spacedock-light").exists())
            self.assertEqual(log.read_text().splitlines(), ["theme-set skip=0 spacedock-light"])

            # Legacy omarchy-theme-set (without THEME_BACKGROUND_STATE_PATH) keeps SKIP_BACKGROUND + bg-set.
            fake_set.write_text(
                f'#!/bin/bash\necho "legacy-set skip=${{OMARCHY_THEME_SKIP_BACKGROUND:-0}} $*" >> "{log}"\n'
            )
            fake_set.chmod(0o755)
            log.write_text("")
            subprocess.check_call(
                [str(ROOT / "bin/before-sunset-apply"), "spacedock-light", "1-horizon.webp"],
                env=env,
            )
            self.assertEqual(
                log.read_text().splitlines(),
                [
                    "legacy-set skip=1 spacedock-light",
                    f"bg-set {theme_bg}/1-horizon.webp",
                ],
            )

    def test_bg_state_attributes_cross_theme_path_to_path_theme(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = pathlib.Path(tmp)
            home = tmp / "home"
            xdg = tmp / "xdg"
            current = home / ".local/state/omarchy/current"
            dark_bg_dir = home / ".config/omarchy/themes/spacedock-dark/backgrounds"
            for d in (current, dark_bg_dir, xdg):
                d.mkdir(parents=True)
            dark_bg = dark_bg_dir / "1-horizon.png"
            dark_bg.write_bytes(b"\x89PNG\r\n\x1a\n")
            (current / "background").symlink_to(dark_bg)
            (current / "theme.name").write_text("spacedock-light\n")

            env = dict(os.environ, HOME=str(home), XDG_RUNTIME_DIR=str(xdg))
            out = json.loads(
                subprocess.check_output([str(ROOT / "bin/before-sunset-bg-state")], env=env, text=True)
            )
            self.assertEqual(out["theme"], "spacedock-dark")

    def test_bg_state_reports_intro_active_from_owe_shell_and_lock(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = pathlib.Path(tmp)
            home = tmp / "home"
            xdg = tmp / "xdg"
            bindir = tmp / "bin"
            current = home / ".local/state/omarchy/current"
            owe_dir = xdg / "owe"
            for d in (current, owe_dir, bindir):
                d.mkdir(parents=True)
            bg = home / "bg.png"
            bg.write_bytes(b"\x89PNG\r\n\x1a\n")
            (current / "background").symlink_to(bg)
            (current / "theme.name").write_text("spacedock-dark\n")

            sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            self.addCleanup(sock.close)
            sock.bind(str(owe_dir / "owed.sock"))

            owe_flag = tmp / "owe-intro"
            shell_flag = tmp / "shell-busy"
            fake_owe = bindir / "owe"
            fake_owe.write_text(
                f"""#!/bin/bash
if [ -e "{owe_flag}" ]; then
  echo '{{"intro":true}}'
else
  echo '{{"intro":false}}'
fi
"""
            )
            fake_owe.chmod(0o755)
            fake_shell = bindir / "omarchy-shell"
            fake_shell.write_text(
                f"""#!/bin/bash
if [ -e "{shell_flag}" ]; then
  echo pending
else
  echo ready
fi
"""
            )
            fake_shell.chmod(0o755)

            env = dict(
                os.environ,
                HOME=str(home),
                XDG_RUNTIME_DIR=str(xdg),
                PATH=f"{bindir}:{os.environ.get('PATH', '')}",
            )

            # Idle: both normal and --intro report false.
            out = json.loads(subprocess.check_output([str(ROOT / "bin/before-sunset-bg-state")], env=env, text=True))
            self.assertEqual(out["introActive"], False)
            out_i = json.loads(subprocess.check_output([str(ROOT / "bin/before-sunset-bg-state"), "--intro"], env=env, text=True))
            self.assertEqual(out_i, {"introActive": False})

            # OWE intro active: both report true.
            owe_flag.touch()
            out = json.loads(subprocess.check_output([str(ROOT / "bin/before-sunset-bg-state")], env=env, text=True))
            self.assertEqual(out["introActive"], True)
            out_i = json.loads(subprocess.check_output([str(ROOT / "bin/before-sunset-bg-state"), "--intro"], env=env, text=True))
            self.assertEqual(out_i, {"introActive": True})
            owe_flag.unlink()

            # Shell cover pending (before OWE reports intro=true): reports true.
            shell_flag.touch()
            out_i = json.loads(subprocess.check_output([str(ROOT / "bin/before-sunset-bg-state"), "--intro"], env=env, text=True))
            self.assertEqual(out_i, {"introActive": True})
            shell_flag.unlink()

            # Theme lock held: --intro reports true without blocking.
            lock_path = xdg / "omarchy-theme-set.lock"
            ready_path = tmp / "locked"
            release_path = tmp / "release"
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
                out_i = json.loads(
                    subprocess.check_output([str(ROOT / "bin/before-sunset-bg-state"), "--intro"], env=env, text=True)
                )
                self.assertEqual(out_i, {"introActive": True})
            finally:
                release_path.touch()
                holder.wait(timeout=5)

    def test_defers_glassy_theme_switch_until_intro_finishes(self):
        owe_dir = self.tmp / "xdg/owe"
        owe_dir.mkdir(parents=True)
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.addCleanup(sock.close)
        sock.bind(str(owe_dir / "owed.sock"))

        intro_flag = self.tmp / "intro-on"
        intro_flag.touch()
        mid_bar = self.tmp / "mid-bar"
        mid_bg = self.tmp / "mid-bg"

        self.script(
            self.tmp / "bin/owe",
            f"""#!/bin/bash
if [ -e "{intro_flag}" ]; then echo '{{"intro":true}}'; else echo '{{"intro":false}}'; fi
""",
        )
        self.script(self.tmp / "bin/omarchy-shell", "#!/bin/bash\necho ready\n")
        self.memory.write_text(
            json.dumps(
                {
                    "version": 1,
                    "backgrounds": {"day": "bg.png"},
                    "transparency": {"day": "none", "night": "glassy"},
                }
            )
        )

        self.run_steps(
            "none",
            [
                (350, f"harness.sh(\"echo night > '{self.current}/theme.name'; {self.link('next.png')}\")"),
                (
                    850,
                    f"harness.sh(\"cp '{self.shell_json}' '{mid_bar}'\")"
                    f"; if (svc.rememberedBackground('night') === 'next.png') harness.sh(\"touch '{mid_bg}'\")",
                ),
                (900, f"harness.sh(\"rm -f '{intro_flag}'\")"),
            ],
            1800,
        )
        self.assertEqual(json.loads(mid_bar.read_text())["bar"]["background"], "none")
        self.assertTrue(mid_bg.exists(), "wallpaper should still be remembered while glassy is deferred")
        self.assertEqual(self.disk_bar(), "glassy")

    def test_none_to_opaque_and_manual_glassy_apply_during_active_intro(self):
        owe_dir = self.tmp / "xdg/owe"
        owe_dir.mkdir(parents=True)
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.addCleanup(sock.close)
        sock.bind(str(owe_dir / "owed.sock"))

        self.script(self.tmp / "bin/owe", "#!/bin/bash\necho '{\"intro\":true}'\n")
        self.script(self.tmp / "bin/omarchy-shell", "#!/bin/bash\necho ready\n")
        after_opaque = self.tmp / "after-opaque"

        self.memory.write_text(
            json.dumps(
                {
                    "version": 1,
                    "backgrounds": {"day": "bg.png"},
                    "transparency": {"day": "none", "night": "opaque"},
                }
            )
        )

        self.run_steps(
            "none",
            [
                (350, f"harness.sh(\"echo night > '{self.current}/theme.name'; {self.link('next.png')}\")"),
                (850, f"harness.sh(\"cp '{self.shell_json}' '{after_opaque}'\")"),
                (900, 'svc.rememberBarBackground("night", "glassy")'),
            ],
            1500,
        )
        self.assertEqual(json.loads(after_opaque.read_text())["bar"]["background"], "opaque")
        self.assertEqual(self.disk_bar(), "glassy")


if __name__ == "__main__":
    unittest.main()
