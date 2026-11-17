# Self-hosted fonts (apps/web)

Loaded by `lib/fonts.ts` with `next/font/local`. They replace `next/font/google`, which downloaded
Google Fonts during every `next build` and intermittently failed builds.

| Family | Source (npm, `files/` copied unmodified) | Version | Licence |
|---|---|---|---|
| Aleo | `@fontsource-variable/aleo@5.3.0` | Google Fonts `v16`, font `Version 2.001`, `wght` axis 100–900 | SIL OFL 1.1, [`aleo/OFL.txt`](aleo/OFL.txt) |
| VT323 | `@fontsource/vt323@5.3.0` | Google Fonts `v18`, font `Version 2.000`, static 400 | SIL OFL 1.1, [`vt323/OFL.txt`](vt323/OFL.txt) |

Fontsource builds these files from the Google Fonts API, so they hold the same font version,
code points and glyph outlines as the files Google served to `next/font/google`. The bytes differ
(Fontsource keeps the full `wght` axis and, for some families, TrueType hinting).

The `unicode-range` values in the loader are the ranges Google's CSS declared for each subset.

## Files (sha256)

| File | Bytes | sha256 |
|---|---|---|
| `aleo/aleo-latin-wght-normal.woff2` | 36876 | `1b5184ff0ac91a59fa6b3bd9dca4aa5c4b2f0bce67187924576a51a8d65bbd73` |
| `aleo/aleo-latin-ext-wght-normal.woff2` | 35376 | `182b2843c5b7b856fa6b237c57fa113c194fb41223fd61995a7131b3489d26e0` |
| `aleo/aleo-vietnamese-wght-normal.woff2` | 9800 | `12d68bf04b2c34b332bd750092dba8bf2630f2232baa04606315871c77db061f` |
| `vt323/vt323-latin-400-normal.woff2` | 17936 | `8ddbebcc1048154132e1d78eb9b1f7850bca1b7d857035ccf1cb4318ebc615b6` |
| `vt323/vt323-latin-ext-400-normal.woff2` | 16372 | `4435f062ebe744d097d0d618ac5ad6b8ea25ee3bd6004c5369c24518e70af1f0` |
| `vt323/vt323-vietnamese-400-normal.woff2` | 7932 | `84b335a53b55c33f919f11b5cf83d857f053097171461eaba10d44be1c623609` |

## Updating

1. `npm pack @fontsource-variable/<id>@<version>` (or `@fontsource/<id>` for static fonts) and copy
   `files/<id>-<subset>-wght-normal.woff2` (static: `-400-normal`) for every subset listed here.
2. Copy the package `LICENSE` to `<id>/OFL.txt` and update the table and hashes above.
3. If Google changed a subset's range, update its `unicode-range` in the loader.
