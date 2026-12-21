# Third-party notices

This plugin is a DeepSeek Harness integration. Its original glue code is MIT
licensed (see `LICENSE`).

It vendors an installed build of **bedboo** and its runtime dependencies so
the bot works from this workspace without a global install:

- bedboo — https://github.com/LiteLDev/bedboo — LGPL-3.0-only, © 2026 LiteLDev
  and bedboo contributors. Snapshot: commit `1d8d2ae4e7b5c062f71a6373b7aede65d6810bb9`
  (2026-11-17). Its source, license texts (`COPYING`, `COPYING.LESSER`) and
  pnpm patches are kept under `vendor/bedboo`. The vendored monorepo root
  `package.json` only changed the `packageManager` field and refreshed the
  local lockfile for installation. For 1.26.71 support, the plugin's local
  build added the `1.26.70` protocol family, its official BDS build alias,
  and upstream minecraft-data data enablement; these local changes are not
  an upstream release.
- `bedrock-protocol` 3.62.0 (with bedboo's 3.61 compatibility patch applied)
  and `minecraft-data` 3.120.0 — MIT, © PrismarineJS contributors.
- bedboo builds on PrismarineJS projects and mineflayer; their MIT license
  files remain in the respective vendored packages. Notable components are
  `bedrock-protocol`, `mineflayer`, `prismarine-auth`, `prismarine-physics`,
  `minecraft-data`, `raknet-native`, `nethernet`, and `@bedboo/bedrock-data`.

bedboo's own `README.md`, `NOTICE.md` files, and package license files
remain in `vendor/bedboo`. Maven/npm-style license texts for dependencies are
included in their vendored package directories.

Minecraft is a trademark of Mojang Synergies AB. This project is not
affiliated with or endorsed by Mojang or Microsoft.
