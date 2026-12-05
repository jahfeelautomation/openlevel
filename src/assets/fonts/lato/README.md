# Lato

The app's typeface, the one the design uses. It is self-hosted, so no page calls out to a font service.

- Files: regular (400) and bold (700), each split into a Latin file and a Latin Extended file. The browser only downloads the Extended file when a name or message needs one of its letters.
- Source: Lato by Łukasz Dziedzic, from the `@fontsource/lato` 5.3.0 package (`files/`), unchanged.
- License: SIL Open Font License 1.1, in `OFL.txt` next to this file. It allows bundling the font with software, as long as the license travels with it and the font is not sold on its own.
- Loaded by the `@font-face` rules at the top of `src/index.css`. Medium (500) shows as regular and semibold (600) as bold, because Lato has no weights in between in this release.
