# Self-hosted fonts (@repo/design-system)

Loaded with `next/font/local` by `lib/ibm-plex-sans.ts`, `lib/fonts.ts` (apps/web) and
`lib/app-fonts.ts` (apps/app). They replace `next/font/google`, which downloaded
Google Fonts during every `next build` and intermittently failed builds.

These are Google Fonts' own files, copied unmodified from their pinned, versioned
`https://fonts.gstatic.com/s/<family>/v<N>/` URLs. They are the files Google's `css2` stylesheet
listed for the request `next/font/google` sent (same query, same User-Agent), so the apps serve the
same bytes as before: every sha256 below is also a file in the `.next/static/media` of a
`next/font/google` build of main.

| Family | `css2` query (as `next/font/google` sent it) | Version | Licence |
|---|---|---|---|
| IBM Plex Sans | `family=IBM+Plex+Sans:wght@400;500;600;700&display=swap` | Google Fonts `v23`, font `Version 3.201`, `wght` 100–700 | SIL OFL 1.1, [`ibm-plex-sans/OFL.txt`](ibm-plex-sans/OFL.txt) |
| JetBrains Mono | `family=JetBrains+Mono:wght@400;500&display=swap` | Google Fonts `v24`, font `Version 2.211`, `wght` 400–800 | SIL OFL 1.1, [`jetbrains-mono/OFL.txt`](jetbrains-mono/OFL.txt) |

Each subset is one file, used by every declared weight. The `unicode-range` of each loader family is
the range Google's CSS declares for that subset, and the fallback metrics are `next/font/google`'s.
`OFL.txt` is the family's SIL OFL 1.1 licence and copyright notice (the same text as the licence in
the family's Fontsource npm package).

Geist Mono is not a Google font. `geist-mono/geist-mono-variable.woff2` is
`dist/fonts/geist-mono/GeistMono-Variable.woff2` from the `geist` npm package (`1.7.0`), copied
unmodified, and `geist-mono/OFL.txt` is that package's `LICENSE.txt` (SIL OFL 1.1). apps/web still
loads it through `geist/font/mono`. apps/app loads this copy in `lib/app-fonts.ts` so it can turn off
`preload`, which `geist/font/mono` hardcodes: apps/app only uses it for `.font-mono`.

## Files (sha256)

| File | Bytes | sha256 | Source |
|---|---|---|---|
| `ibm-plex-sans/ibm-plex-sans-latin.woff2` | 40240 | `056e4e2459f57a0033c8c9c844ff19d6e42ac8602027803d4345823bcc939818` | https://fonts.gstatic.com/s/ibmplexsans/v23/zYXzKVElMYYaJe8bpLHnCwDKr932-G7dytD-Dmu1syxeKYbSB4Zh.woff2 |
| `ibm-plex-sans/ibm-plex-sans-latin-ext.woff2` | 25868 | `ae1d854fefa1167a79071f1afe01d4d51b60c5840c1be36dd74bd5fe7375b405` | https://fonts.gstatic.com/s/ibmplexsans/v23/zYXzKVElMYYaJe8bpLHnCwDKr932-G7dytD-Dmu1syxQKYbSB4ZhRNU.woff2 |
| `ibm-plex-sans/ibm-plex-sans-vietnamese.woff2` | 9612 | `526a4dd36c3af41f73a623e852302d8947d7fd4c00ee3026d82ef1f24a412fcd` | https://fonts.gstatic.com/s/ibmplexsans/v23/zYXzKVElMYYaJe8bpLHnCwDKr932-G7dytD-Dmu1syxRKYbSB4ZhRNU.woff2 |
| `ibm-plex-sans/ibm-plex-sans-greek.woff2` | 16296 | `a29d4e6345cdb7e2b6daabf4961a6dcafcbc7ed1eac26186ca4a004cd32d64d8` | https://fonts.gstatic.com/s/ibmplexsans/v23/zYXzKVElMYYaJe8bpLHnCwDKr932-G7dytD-Dmu1syxdKYbSB4ZhRNU.woff2 |
| `ibm-plex-sans/ibm-plex-sans-cyrillic.woff2` | 25408 | `5bac72520e0a9a5669e08b15fa1e15be6f4da74aa0b2d4315a97c11e1465120a` | https://fonts.gstatic.com/s/ibmplexsans/v23/zYXzKVElMYYaJe8bpLHnCwDKr932-G7dytD-Dmu1syxaKYbSB4ZhRNU.woff2 |
| `ibm-plex-sans/ibm-plex-sans-cyrillic-ext.woff2` | 19684 | `c01b3de8c8058462caadd044a6b874a9f4d7098d7d71d6c70e6a278096b8640e` | https://fonts.gstatic.com/s/ibmplexsans/v23/zYXzKVElMYYaJe8bpLHnCwDKr932-G7dytD-Dmu1syxTKYbSB4ZhRNU.woff2 |
| `jetbrains-mono/jetbrains-mono-latin.woff2` | 31340 | `2c32b9b3ee358c119e210f6f5195f9bd34894d78a785ff2e95d60e718e400af4` | https://fonts.gstatic.com/s/jetbrainsmono/v24/tDbv2o-flEEny0FZhsfKu5WU4zr3E_BX0PnT8RD8yKwBNntkaToggR7BYRbKPxDcwgknk-4.woff2 |
| `jetbrains-mono/jetbrains-mono-latin-ext.woff2` | 11596 | `9c38cb2d0d2d93c1ee6e21fa78db76f13ea7e15e15cc64214c7ca89b6aaa35c4` | https://fonts.gstatic.com/s/jetbrainsmono/v24/tDbv2o-flEEny0FZhsfKu5WU4zr3E_BX0PnT8RD8yKwBNntkaToggR7BYRbKPx7cwgknk-6nFg.woff2 |
| `jetbrains-mono/jetbrains-mono-vietnamese.woff2` | 5872 | `d44eb1936043a56038eb02dd70b243f379bef65783f94ec12f277550720411f1` | https://fonts.gstatic.com/s/jetbrainsmono/v24/tDbv2o-flEEny0FZhsfKu5WU4zr3E_BX0PnT8RD8yKwBNntkaToggR7BYRbKPx_cwgknk-6nFg.woff2 |
| `jetbrains-mono/jetbrains-mono-greek.woff2` | 6800 | `49c3da6c9a2b279b0f1f860f5cfb1f5dc38d88a5c7be9c9b1837bbc4e3db6111` | https://fonts.gstatic.com/s/jetbrainsmono/v24/tDbv2o-flEEny0FZhsfKu5WU4zr3E_BX0PnT8RD8yKwBNntkaToggR7BYRbKPxPcwgknk-6nFg.woff2 |
| `jetbrains-mono/jetbrains-mono-cyrillic.woff2` | 8892 | `4995a9a43ac659ec32fcd8b463755cd6a07b31a6e6b3894a6a153b661cf490e2` | https://fonts.gstatic.com/s/jetbrainsmono/v24/tDbv2o-flEEny0FZhsfKu5WU4zr3E_BX0PnT8RD8yKwBNntkaToggR7BYRbKPxTcwgknk-6nFg.woff2 |
| `jetbrains-mono/jetbrains-mono-cyrillic-ext.woff2` | 1664 | `9343de2ca5d9549f792e7962375af8efb0f320c7643bfd36c884b5a30e5c396f` | https://fonts.gstatic.com/s/jetbrainsmono/v24/tDbv2o-flEEny0FZhsfKu5WU4zr3E_BX0PnT8RD8yKwBNntkaToggR7BYRbKPx3cwgknk-6nFg.woff2 |
| `geist-mono/geist-mono-variable.woff2` | 71004 | `5f687a5dd4c87da13deaff9f6b9503d5e62249ff501265a96b134565f9aa8c87` | npm `geist@1.7.0`, `dist/fonts/geist-mono/GeistMono-Variable.woff2` |

## Updating

1. Fetch the `css2` stylesheet the way `next/font/google` does: the query above with
   `https://fonts.googleapis.com/css2?`, and the User-Agent from
   `node_modules/next/dist/compiled/@next/font/dist/google/fetch-resource.js` (it decides the format):

   ```sh
   UA='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/104.0.0.0 Safari/537.36'
   curl -sA "$UA" 'https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&display=swap'
   ```

2. Each `/* <subset> */ @font-face` block has one `src: url(...)`, shared by all weights. Use only
   pinned `https://fonts.gstatic.com/s/<family>/v<N>/….woff2` URLs. Google sometimes answers with
   dynamic `fonts.gstatic.com/l/font?kit=…` URLs (different bytes); if so, fetch the CSS again.
3. Download each file unmodified to `<family>/<family>-<subset>.woff2`
   (`curl -sA "$UA" -o <file> <url>`) and update the tables above (URL, bytes, `sha256sum`).
4. If Google changed a subset's `unicode-range` or a family's subsets or weights, update the loader
   (`lib/fonts.ts`) to match.
5. Keep `<family>/OFL.txt`; update it if the family's licence or copyright notice changes.
