# Self-hosted fonts (apps/web)

Loaded by `lib/fonts.ts` with `next/font/local`. They replace `next/font/google`, which downloaded
Google Fonts during every `next build` and intermittently failed builds.

These are Google Fonts' own files, copied unmodified from their pinned, versioned
`https://fonts.gstatic.com/s/<family>/v<N>/` URLs. They are the files Google's `css2` stylesheet
listed for the request `next/font/google` sent (same query, same User-Agent), so the apps serve the
same bytes as before: every sha256 below is also a file in the `.next/static/media` of a
`next/font/google` build of main.

| Family | `css2` query (as `next/font/google` sent it) | Version | Licence |
|---|---|---|---|
| Aleo | `family=Aleo:wght@300;400&display=swap` | Google Fonts `v16`, font `Version 2.001`, `wght` 100–900 | SIL OFL 1.1, [`aleo/OFL.txt`](aleo/OFL.txt) |
| VT323 | `family=VT323:wght@400&display=swap` | Google Fonts `v18`, font `Version 2.000`, static | SIL OFL 1.1, [`vt323/OFL.txt`](vt323/OFL.txt) |

Each subset is one file, used by every declared weight. The `unicode-range` of each loader family is
the range Google's CSS declares for that subset, and the fallback metrics are `next/font/google`'s.
`OFL.txt` is the family's SIL OFL 1.1 licence and copyright notice (the same text as the licence in
the family's Fontsource npm package).

## Files (sha256)

| File | Bytes | sha256 | Source |
|---|---|---|---|
| `aleo/aleo-latin.woff2` | 36932 | `4fe85431ac3d89b971b97ae4390d511b72bdd9c8d9b1600c46095f4458de5b2b` | https://fonts.gstatic.com/s/aleo/v16/c4mv1nF8G8_swA3J0R9rkoc.woff2 |
| `aleo/aleo-latin-ext.woff2` | 35304 | `b859f8006c0ab53d9937f3ac9c53532c9711ec80b0faa4a70c8511742d5729ac` | https://fonts.gstatic.com/s/aleo/v16/c4mv1nF8G8_swAPJ0R9rkodF_Q.woff2 |
| `aleo/aleo-vietnamese.woff2` | 9716 | `9bb2745cb50a7a2f5cc45e4c9f52387ef0d6be4e3db21a6861600a8e1bb21264` | https://fonts.gstatic.com/s/aleo/v16/c4mv1nF8G8_swALJ0R9rkodF_Q.woff2 |
| `vt323/vt323-latin.woff2` | 7192 | `043a60145af2ddbcd0a6452625cb0bfc4e18b222c76dcd1d4a0106715472faba` | https://fonts.gstatic.com/s/vt323/v18/pxiKyp0ihIEF2isfFJXUdVNF.woff2 |
| `vt323/vt323-latin-ext.woff2` | 7172 | `dcbaf698a44537496c6d2774f775af8b6f382d9f1773f1b408bd01fe515ae8bc` | https://fonts.gstatic.com/s/vt323/v18/pxiKyp0ihIEF2isRFJXUdVNFKPY.woff2 |
| `vt323/vt323-vietnamese.woff2` | 3380 | `0ee3d783a89f050280fb48f7fec8602c6922da1716856f75089e4c77d61de9c7` | https://fonts.gstatic.com/s/vt323/v18/pxiKyp0ihIEF2isQFJXUdVNFKPY.woff2 |

## Updating

1. Fetch the `css2` stylesheet the way `next/font/google` does: the query above with
   `https://fonts.googleapis.com/css2?`, and the User-Agent from
   `node_modules/next/dist/compiled/@next/font/dist/google/fetch-resource.js` (it decides the format):

   ```sh
   UA='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/104.0.0.0 Safari/537.36'
   curl -sA "$UA" 'https://fonts.googleapis.com/css2?family=Aleo:wght@300;400&display=swap'
   ```

2. Each `/* <subset> */ @font-face` block has one `src: url(...)`, shared by all weights. Use only
   pinned `https://fonts.gstatic.com/s/<family>/v<N>/….woff2` URLs. Google sometimes answers with
   dynamic `fonts.gstatic.com/l/font?kit=…` URLs (different bytes); if so, fetch the CSS again.
3. Download each file unmodified to `<family>/<family>-<subset>.woff2`
   (`curl -sA "$UA" -o <file> <url>`) and update the tables above (URL, bytes, `sha256sum`).
4. If Google changed a subset's `unicode-range` or a family's subsets or weights, update the loader
   (`lib/fonts.ts`) to match.
5. Keep `<family>/OFL.txt`; update it if the family's licence or copyright notice changes.
