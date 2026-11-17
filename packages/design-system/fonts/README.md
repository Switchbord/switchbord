# Self-hosted fonts (@repo/design-system)

Loaded by `lib/fonts.ts` with `next/font/local`. They replace `next/font/google`, which downloaded
Google Fonts during every `next build` and intermittently failed builds.

| Family | Source (npm, `files/` copied unmodified) | Version | Licence |
|---|---|---|---|
| IBM Plex Sans | `@fontsource-variable/ibm-plex-sans@5.3.0` | Google Fonts `v23`, font `Version 3.201`, `wght` axis 100–700 | SIL OFL 1.1, [`ibm-plex-sans/OFL.txt`](ibm-plex-sans/OFL.txt) |
| JetBrains Mono | `@fontsource-variable/jetbrains-mono@5.3.0` | Google Fonts `v24`, font `Version 2.211`, `wght` axis 100–800 | SIL OFL 1.1, [`jetbrains-mono/OFL.txt`](jetbrains-mono/OFL.txt) |

Fontsource builds these files from the Google Fonts API, so they hold the same font version,
code points and glyph outlines as the files Google served to `next/font/google`. The bytes differ
(Fontsource keeps the full `wght` axis and, for some families, TrueType hinting).

The `unicode-range` values in the loader are the ranges Google's CSS declared for each subset.

## Files (sha256)

| File | Bytes | sha256 |
|---|---|---|
| `ibm-plex-sans/ibm-plex-sans-latin-wght-normal.woff2` | 45712 | `e2291e842cf5af167122a22881a740c7f2dda7716f1e8cd76680264f4a859470` |
| `ibm-plex-sans/ibm-plex-sans-latin-ext-wght-normal.woff2` | 30964 | `d160e20920ae4d6556518d352d3af27a74e9b0de3d8fe17b1c1044fc75aa2f81` |
| `ibm-plex-sans/ibm-plex-sans-vietnamese-wght-normal.woff2` | 13160 | `73e7f7b1c980416ae0c2461268b14c7cfcce0668e683dc43fbb11a82a227b9f2` |
| `ibm-plex-sans/ibm-plex-sans-greek-wght-normal.woff2` | 19500 | `f598dd0700f155e2facfaa8ecfacace397d4c2c153e9ce37ab7ad310e8505bc2` |
| `ibm-plex-sans/ibm-plex-sans-cyrillic-wght-normal.woff2` | 29512 | `9409ee21811f0f5272b7e1d828fe8838005b0573481ef906e7e55b63f6610ab0` |
| `ibm-plex-sans/ibm-plex-sans-cyrillic-ext-wght-normal.woff2` | 23568 | `7d0037a170882a49e65a45c38ef195237bb07b1cc791d078379f0ac0d7ae1935` |
| `jetbrains-mono/jetbrains-mono-latin-wght-normal.woff2` | 40404 | `18be452724bfdc236c074ca94a249a7f41a86752c7d04ab258ce9ed5651f6a7e` |
| `jetbrains-mono/jetbrains-mono-latin-ext-wght-normal.woff2` | 15196 | `79bfdab9ba467e26eea4122e6f2567e188dd8a09a8c730d501fc487c4ab99c6e` |
| `jetbrains-mono/jetbrains-mono-vietnamese-wght-normal.woff2` | 7504 | `2288795da89dd97e648954b96e22b4501bd85dfc453264460b252f888b582ca2` |
| `jetbrains-mono/jetbrains-mono-greek-wght-normal.woff2` | 9004 | `ee863198077f3093ffa81c072581cc4bd608a04e60a8a9c0b846396ce4f14109` |
| `jetbrains-mono/jetbrains-mono-cyrillic-wght-normal.woff2` | 12108 | `d274604c40757f98f07df623a8b8fb5194508a6fa4f5413a7a107f09e3b7452a` |
| `jetbrains-mono/jetbrains-mono-cyrillic-ext-wght-normal.woff2` | 2028 | `593ccd6fe36e299e151aeae4521be9bfe83ac487d96d7cdb44f50be4a04041c7` |

## Updating

1. `npm pack @fontsource-variable/<id>@<version>` (or `@fontsource/<id>` for static fonts) and copy
   `files/<id>-<subset>-wght-normal.woff2` (static: `-400-normal`) for every subset listed here.
2. Copy the package `LICENSE` to `<id>/OFL.txt` and update the table and hashes above.
3. If Google changed a subset's range, update its `unicode-range` in the loader.
