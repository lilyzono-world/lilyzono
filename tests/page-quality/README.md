# Quality check on drawn pages

Five pages drawn by [draw.ts](draw.ts), each with and without its text. The true words and the true picture behind every letter are known, so finding, reading and cleaning can be measured without a scan that may not be shared.

```sh
npm run build
npm run test:page-quality            # all pages; add names to choose, for example: -- small tones
```

It runs Studio's own code and models in Chromium, with **Without NVIDIA** and **Remove SFX** selected. The first run downloads the models. A page takes about 5 minutes on 4 CPU cores and less than a minute once the browser has kept what this build found in it, so CI does not run it. The cleaned pages and every number are saved in `dist/page-quality/`.

| Page | What it tests |
| --- | --- |
| `balloons` | Dialogue in white balloons over plain drawings |
| `tones` | Words printed on grey tone, on black and in boxes |
| `effects` | Drawn sounds over speed lines and hatching, with shouted dialogue |
| `small` | Small handwriting, and drawings that look like text but are not |
| `notes` | Small handwritten notes with a white edge, written over the outlines of balloons |

## Results

Studio in development after v0.9.9, December 2026, in Chromium on Linux with 4 CPU cores. The Windows app runs the same models in its own engine; this check does not cover that engine.

| Text | Lines | Found | Characters read correctly | Removed |
| --- | --- | --- | --- | --- |
| Balloons | 22 | 22 | 98% | 22 |
| Captions | 3 | 3 | 97% | 3 |
| Text on art | 14 | 14 | 82% | 14 |
| Sound effects | 4 | 4 | 33% | 4 |

| Page | False regions | Pixels changed outside the text | Difference where text was |
| --- | --- | --- | --- |
| `balloons` | 0 | 0% | 0 |
| `tones` | 0 | 0.002% | 3.7 |
| `effects` | 0 | 0% | 7.4 |
| `small` | 0 | 0% | 0.1 |
| `notes` | 0 | 0% | 2 |

What went wrong:

- `tones`: `三年後　東京駅` was read as `三年後、東京駅`.
- `effects`: `ドドドド` was read as `ドキドキ`, `バキッ` as `バキキッ`, `ゴゴゴ` as `コンコ` and `ザッ` as `エァルソ`.
- `small`: `ねむい` was read as `おむい` and `てへっ` as `で笑う`.
- `notes`: `じー…` was read as `じーーー`. `ぽんっ`, written across the outline of a balloon, was taken for the end of the dialogue in it. The letters are removed and the outline is joined where the tail begins; the tail opening stays open.

On a Windows 11 laptop the same build finds, removes and cleans the same, but reads `ドドドド` as `ドギギオ`, so sound effects are at 25% there instead of 33%.

## How it is counted

- **Found**: the regions of a line cover at least 70% of its text pixels.
- **Characters read correctly**: single-character edits between what was read and the true text, in lines that were found. Spaces and full-width or half-width forms do not count.
- **Removed**: at most 2% of the line's text pixels are still as they were and were not repainted. How good the new drawing is shows in the difference below.
- **Pixels changed outside the text**: share of the page that changed by more than 16 of 255 levels, more than 8 pixels away from any letter.
- **Difference where text was**: mean difference from the true picture in and around the letters, in levels of 255. 0 is a perfect repair.

These are simple drawings with printed fonts. They show whether a change makes something better or worse; they do not say how well the app does on real comics, where handwriting and dense art are harder.

## Changing the pages

Edit `draw.ts`, then draw them again. This needs the web fonts, which are all under the SIL Open Font License: [Shippori Antique](https://fonts.google.com/specimen/Shippori+Antique), [Dela Gothic One](https://fonts.google.com/specimen/Dela+Gothic+One), [Yomogi](https://fonts.google.com/specimen/Yomogi) and [Noto Sans JP](https://fonts.google.com/noto/specimen/Noto+Sans+JP).

```sh
npm run test:page-quality -- --draw
```
