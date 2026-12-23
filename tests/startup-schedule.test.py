#!/usr/bin/env python3
"""Runs Service.qml offscreen from a cold start and records every switch it asks for.

The sun says night and the fixed hours say day, whatever the time is, so acting
on the fallback before the location is in shows up as a switch to the day theme.
"""

import datetime
import json
import os
import pathlib
import shutil
import subprocess
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent

LOCATION_STUB = """import json, sys
cached, looked_up = json.loads({data!r})
if "--cached" in sys.argv:
    print(json.dumps({{"fresh": False, "location": cached}}))
else:
    print(json.dumps({{"fresh": looked_up is not None, "location": looked_up or cached}}))
"""


def midnight_place():
    """Somewhere on the equator where it is the middle of the night right now."""
    now = datetime.datetime.now(datetime.timezone.utc)
    longitude = -15 * (now.hour + now.minute / 60)
    return {"name": "X", "latitude": 0, "longitude": longitude + 360 if longitude < -180 else longitude}


def daytime_hours():
    now = datetime.datetime.now()
    clock = lambda hours: (now + datetime.timedelta(hours=hours)).strftime("%H:%M")
    return {"day": clock(-6), "night": clock(6)}


@unittest.skipIf(shutil.which("quickshell") is None, "quickshell is not installed")
class StartupSchedule(unittest.TestCase):
    def start(self, cached=None, looked_up=None, weather=None, lookup_delay=400, **settings):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = pathlib.Path(tmp)
            home, plugin, log = tmp / "home", tmp / "plugin", tmp / "log"
            state = home / ".local/state/omarchy"
            for directory in (state / "current", state / "settings", tmp / "xdg"):
                directory.mkdir(parents=True)
            (state / "current/theme.name").write_text("night-theme\n")
            if weather:
                (state / "settings/weather.json").write_text(json.dumps(weather))
            log.touch()

            # Nothing here may reach the real desktop: every helper is a stand-in.
            shutil.copytree(ROOT, plugin, ignore=shutil.ignore_patterns(".git", "docs"))
            for helper in (plugin / "bin").iterdir():
                helper.write_text(f'#!/bin/bash\n[ $# = 0 ] || echo "{helper.name} $*" >> "{log}"\n')
            (plugin / "bin/before-sunset-auto-location").write_text(
                LOCATION_STUB.format(data=json.dumps([cached, looked_up])))
            machine = plugin / "LocationState.js"
            machine.write_text(machine.read_text().replace("s.delay = 10000", f"s.delay = {lookup_delay}"))

            entry = {"id": "priard.before-sunset", "dayTheme": "day-theme", "nightTheme": "night-theme",
                     "autoMode": "sun", "fixed": daytime_hours(), "nightlight": {"mode": "auto"}, **settings}
            (tmp / "harness.qml").write_text(f"""import QtQuick
import Quickshell
import "{plugin.as_uri()}" as BS
ShellRoot {{
  BS.Service {{
    id: svc
    shell: ({{ shellConfig: ({{ bar: {{ layout: {{ right: [{json.dumps(entry)}] }} }} }}) }})
  }}
  Timer {{
    interval: 1500; running: true
    onTriggered: {{ console.log("RESULT:" + svc.autoSource + ":" + svc.side); Qt.quit() }}
  }}
}}
""")
            env = {k: v for k, v in os.environ.items() if k != "HYPRLAND_INSTANCE_SIGNATURE"}
            env.update(HOME=str(home), XDG_RUNTIME_DIR=str(tmp / "xdg"), QT_QPA_PLATFORM="offscreen")
            res = subprocess.run(["timeout", "8", "quickshell", "-p", str(tmp / "harness.qml")],
                                 env=env, capture_output=True, text=True)
            output = res.stdout + res.stderr
            self.assertEqual(res.returncode, 0, output)
            self.assertNotRegex(output, "ReferenceError|TypeError")
            result = output.split("RESULT:", 1)[1].split()[0]
            calls = log.read_text().splitlines()
            themes = [c for c in calls if "day-theme" in c or "night-theme" in c]
            warmth = [c.split()[1] for c in calls if c.startswith("before-sunset-nightlight ")]
            return result, len(themes), warmth

    def test_detected_place_is_waited_for(self):
        self.assertEqual(self.start(looked_up=midnight_place(), autoLocation=True), ("sun:night", 0, ["4000"]))

    def test_last_detected_place_needs_no_lookup(self):
        self.assertEqual(self.start(cached=midnight_place(), autoLocation=True, lookup_delay=60000),
                         ("sun:night", 0, ["4000"]))

    def test_shared_weather_place_is_waited_for(self):
        self.assertEqual(self.start(weather=midnight_place()), ("sun:night", 0, ["4000"]))

    def test_fixed_hours_take_over_when_the_lookup_fails(self):
        self.assertEqual(self.start(autoLocation=True), ("fixed:day", 1, ["6500"]))

    def test_fixed_hours_take_over_without_any_location(self):
        self.assertEqual(self.start(), ("fixed:day", 1, ["6500"]))

    def test_fixed_schedule_and_pins_do_not_wait(self):
        self.assertEqual(self.start(autoLocation=True, autoMode="fixed", lookup_delay=60000),
                         ("fixed:day", 1, ["6500"]))
        self.assertEqual(self.start(autoLocation=True, mode="day", lookup_delay=60000), (":day", 1, []))


if __name__ == "__main__":
    unittest.main()
