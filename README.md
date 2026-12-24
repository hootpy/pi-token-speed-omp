# pi-token-speed-omp

Local OMP-native port of [pi-token-speed 0.12.0](https://github.com/gsanhueza/pi-token-speed), MIT licensed. Stored outside `node_modules` so npm upgrades cannot overwrite the port.

## Commands

- `/tps`: edit global token-speed settings through OMP's built-in selection and input dialogs.
- `/tps overrides`: add, edit, reset, and delete provider-specific overrides.
- Escape or Back cancels the current dialog. Changes persist immediately.
- Each setting has a reset action. Groups and all settings can also be reset. Provider resets inherit base values rather than copying them.

Display mode, icon, update interval, provider token counts, count strategy, sliding window, final TPS behavior, duration formatting, thresholds, tier colors, and suffix colors remain configurable. Colors use `#RRGGBB`; suffix colors may be cleared with an empty input. The legacy live-preview color picker and single-key menu shortcuts are replaced by native dialogs.

Streaming TPS, time-to-first-token, token totals, and provider-specific configuration use the original measurement engine. Settings remain in the `tokenSpeed` block of `settings.json` in OMP's agent directory (normally `~/.omp/agent/settings.json`). Other JSON keys are preserved. No settings are migrated to OMP's YAML config.

## Install on another machine

Requires OMP. Verified with OMP 19.8.14. The plugin has no npm dependencies; a separate Bun installation is only needed to run development checks.

This repository is private. Authenticate GitHub CLI as an account with repository access, then clone and link:

```sh
gh auth login
mkdir -p ~/Documents
gh repo clone hootpy/pi-token-speed-omp ~/Documents/pi-token-speed-omp
omp plugin link ~/Documents/pi-token-speed-omp
omp plugin doctor --load-extensions
```

If the upstream `pi-token-speed` package is installed, disable it with `omp plugin disable pi-token-speed` to avoid duplicate `/tps` commands.

Restart OMP after installation. The port's source is versioned here; no local patching or npm installation is needed. Settings are machine-local and are not included in this repository.

## Update

```sh
git -C ~/Documents/pi-token-speed-omp pull --ff-only
omp plugin doctor --load-extensions
```

Restart OMP to load the updated source.

## Development checks

With Bun installed:

```sh
cd ~/Documents/pi-token-speed-omp
bun run test
bun run check
```

The build check writes to the ignored `dist/` directory. The linked extension runs directly from `src/index.ts`.
