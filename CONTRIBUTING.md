# Contributing to Before Sunset

Contributions, bug reports, and pull requests are welcome.

## Branching and pull requests

- **`main` is the release branch.** It always reflects the latest released version in `manifest.json`. Do not target `main` directly with feature or fix pull requests.
- **`next` is the integration branch** where changes are collected and tested for the upcoming release. Open all pull requests against **`next`**. Maintainers merge `next` into `main` when cutting a release.
- **One topic branch per pull request.** When working from a fork, sync with `upstream/next` and create a dedicated branch for each change (for example `fix/startup-location-wait` or `feat/bar-background-glassy`). Avoid committing directly to `main` or `next` in your fork, and split unrelated changes into separate pull requests.
- **Do not bump the release version in feature/fix PRs.** Leave `manifest.json`, the version heading in `README.md`, and dated `CHANGELOG.md` release headings alone. Add user-visible notes under `## [Unreleased]` in `CHANGELOG.md` when appropriate.

```bash
git fetch upstream
git checkout -b fix/my-change upstream/next
```

## Design and safety conventions

Before Sunset runs inside Omarchy's long-lived, unsandboxed Quickshell process (`omarchy-shell`), and follows the Omarchy plugin marketplace rules:

- **Pure state logic:** Keep non-trivial state machines and calculations in pure `.js` modules (`Sun.js`, `LocationState.js`, `BarBackgroundState.js`) with automated unit and state-space tests in `tests/`. Keep `Service.qml` a thin shell around them.
- **Untrusted text:** Set `textFormat: Text.PlainText` on QML `Text` elements. Strip markup and leading dashes before passing external text to `omarchy-notification-send` or other shell commands.
- **Network access:** Network requests must stay strictly opt-in, documented in `README.md`, bounded by timeouts and streaming byte caps, and safe against symlinks/FIFOs when reading or writing cache files.
- **Bounded helpers:** Native tool calls in `bin/` helpers (`hyprctl`, `pactl`, `udevadm`, `asdcontrol`, Omarchy helpers) must not be able to hang indefinitely; use timeouts/deadlines.
- **Translations and layout:** Keep UI strings in `i18n/en.json` and `i18n/pl.json` (at minimum `i18n/en.json` if you cannot translate Polish). Verify new controls fit inside the `360px` panel width in both English and longer translations.
- **Locale-independent tests:** Tests must pass under both `LC_ALL=C` and comma-decimal locales such as `LC_ALL=pl_PL.UTF-8` (for example, set `LC_NUMERIC=C` when formatting floating-point timestamps in bash helpers/mocks).

## Testing and verification

Run the automated checks from the repository root before opening a pull request:

```bash
node tests/state-machines.test.cjs
python3 tests/location-cache.test.py
qmllint -I /usr/lib/qt6/qml -I /usr/share/omarchy/shell Service.qml BeforeSunsetPanel.qml
grep -l '^#!/bin/bash' bin/before-sunset-* | xargs -r bash -n
jq -e . i18n/*.json >/dev/null
git diff --check
```

Run any additional integration tests present in `tests/` (such as `tests/bar-shell.test.py` and `tests/startup-schedule.test.py` on `next`) as well.

When testing live in Omarchy, note that saving QML files under `~/.config/omarchy/plugins/` does not replace an already-running service instance or mounted bar widget; run `omarchy restart shell` before concluding anything about live behavior.

In your pull request description, state clearly what you tested (automated/offscreen vs. live desktop session) and call out anything you could not verify live.

## AI-assisted contributions

AI-assisted pull requests are welcome as long as you review, understand, and verify the changes yourself. If you use an AI coding tool, point it at [`AGENTS.md`](AGENTS.md) and disclose AI assistance in the PR description if you wish.

## Attribution

Merged pull requests, bug reports, and accepted suggestions are credited with `@handle` mentions in release notes and [`CHANGELOG.md`](CHANGELOG.md), and listed with GitHub profile links in the **Contributors** section of [`README.md`](README.md).
