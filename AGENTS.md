# AGENTS.md

Instructions for AI coding agents working on `priard/omarchy-before-sunset` (Before Sunset).

## Git and PR workflow (read first)

1. **Always base work on and target `next` — never `main`.**
   - `main` holds the latest released version and is updated only when maintainers merge `next` into `main` for a release.
   - All feature, fix, test, and refactor pull requests must target **`next`**.
2. **Use a dedicated topic branch per pull request.**
   - In a fork (or locally), branch from `next` (e.g. `fix/<short-name>` or `feat/<short-name>`).
   - Never commit directly to `main` or `next` in a fork.
   - Keep each PR focused on one logical change; split independent fixes into separate branches and PRs.
3. **Do not bump release versions in PRs.**
   - Do not change `version` in `manifest.json`, the version in `README.md`, or create a dated release section in `CHANGELOG.md`.
   - Put user-visible notes under `## [Unreleased]` in `CHANGELOG.md` if applicable.

## Architecture and coding standards

- **Thin QML shell, pure JS core:** Put state machines and pure calculations in `.js` files (`Sun.js`, `Sky.js`, `LocationState.js`, `BarBackgroundState.js`) and test them directly in `tests/state-machines.test.cjs`. Keep `Service.qml` and `BeforeSunsetPanel.qml` thin.
- **Live shell reload caveat:** Editing files under `~/.config/omarchy/plugins/priard.before-sunset/` does **not** swap out the running `Service.qml` instance or mounted bar widget; run `omarchy restart shell` before judging live behavior. Never run destructive or desktop-mutating commands against the user's real `$HOME` from automated tests — use temporary `HOME` and `XDG_RUNTIME_DIR` with `QT_QPA_PLATFORM=offscreen` and stubbed helpers.
- **Security & Omarchy marketplace requirements:**
  - Always set `textFormat: Text.PlainText` on plugin `Text` elements; sanitize external strings before passing them to `omarchy-notification-send` or any CLI.
  - Keep network requests strictly opt-in, HTTPS-only, bounded by timeouts and streaming byte limits, and documented in `README.md`.
  - Use safe descriptor-based file handling (`O_NOFOLLOW`, `O_NONBLOCK`, ownership/size checks) for cache files.
  - Put timeouts/deadlines on external tool calls so a wedged device or helper cannot block the shell.
- **i18n & layout:** Keep strings in `i18n/en.json` and `i18n/pl.json` (or note missing translations explicitly). Keep panel controls within the `360px` panel width across English and longer locales like Polish.
- **Locale safety:** Tests must work under both `LC_ALL=C` and non-English locales such as `LANG=pl_PL.UTF-8` (where bash `$EPOCHREALTIME` and formatted numbers use a comma decimal separator).

## Verification checklist

Before finishing or opening a PR, run all checks present in the branch (and check under a comma-decimal locale too when touching shell/Python tests):

```bash
node tests/state-machines.test.cjs
python3 tests/location-cache.test.py
# Run any other tests/*.test.py present on `next` (e.g. bar-shell.test.py, startup-schedule.test.py)
qmllint -I /usr/lib/qt6/qml -I /usr/share/omarchy/shell Service.qml BeforeSunsetPanel.qml
grep -l '^#!/bin/bash' bin/before-sunset-* | xargs -r bash -n
jq -e . i18n/*.json >/dev/null
git diff --check
```

Report accurately what was executed and what was not live-tested. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for full details.

## Release workflow (maintainers)

When preparing a release (`next` → `main`):

1. **Bump the version in all three places:** `manifest.json`, the heading in `README.md`, and `CHANGELOG.md` (turning `## [Unreleased]` into a dated `## [X.Y.Z] - YYYY-MM-DD` section).
2. **Credit every contributor included in the release:**
   - **`CHANGELOG.md`:** Mention who submitted each PR, reported a bug, or suggested a change using their GitHub handle and PR/issue reference (e.g., `Contributed by @handle in #16.`, `Reported by @handle in #8.`, `Suggested by @handle in #12.`).
   - **Release PR / release notes:** Include explicit thank-yous with `@handle` mentions and PR/issue numbers for everyone who contributed code, bug reports, or ideas to the release.
   - **`README.md` (`## Contributors`):** Add or update every contributor (PR authors, bug reporters, and feature suggesters) with a link to their GitHub profile (`[@handle](https://github.com/handle)`).
