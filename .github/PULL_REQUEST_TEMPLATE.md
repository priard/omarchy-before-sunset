## Summary

<!-- Briefly describe what changed and why. -->

## Verification

<!-- List the commands you ran and state clearly whether this was tested live or only offscreen. -->

- [ ] Targeted the `next` branch (not `main`) from a dedicated topic branch
- [ ] Kept the PR focused on one logical change (no version bump in `manifest.json`)
- [ ] Ran `node tests/state-machines.test.cjs` and all `python3 tests/*.test.py` suites
- [ ] Ran `qmllint -I /usr/lib/qt6/qml -I /usr/share/omarchy/shell Service.qml BeforeSunsetPanel.qml`, `grep -l '^#!/bin/bash' bin/before-sunset-* | xargs -r bash -n`, `jq -e . i18n/*.json`, and `git diff --check`
- [ ] Updated `README.md`, `CHANGELOG.md` (`## [Unreleased]`), and `i18n/*.json` where relevant
