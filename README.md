# Glyph Aperture Control

A single-screen 2D atmospheric puzzle-action game built with vanilla HTML5 Canvas, CSS, and JavaScript (no external libraries or asset files).

## Running Locally

Because the game uses zero external assets or build steps, you can run it in either of two ways:

1. **Direct Browser Open**
   - Double-click `index.html` or open it in any modern browser (Chrome, Edge, Firefox).

2. **Local Static Server (Recommended)**
   ```powershell
   python -m http.server 8000
   ```
   Then open `http://localhost:8000` in your browser.

## Controls

| Action | Key / Input |
| --- | --- |
| Move | `W` `A` `S` `D` or Arrow Keys |
| Rotate Obelisk Mechanism | `Space` (near West/East obelisk) |
| Leap / Dash | `Space` (away from obelisks) or `Shift` |
| Open / Close Iris Aperture | `E` (open) / `Q` (close) near obelisk |
| Wind Compensation Trim | `Z` / `X` |
| Capture Silhouette | `F` (when projection is centered & sharp) |
| Activate Collected Glyphs | `1` `2` `3` `4` or click HUD glyph slots |
| Toggle Sound Mute | `M` or HUD speaker button |
| Pause / Resume | `P` or `Esc` |
| Restart | `R` or HUD `RESTART` button |
| Collider Debug Overlay | `C` or `F3` |

## Project Files

- `index.html` — Game stage, ancient-stone HUD, glyph/challenge panels, settings modal, and state overlays.
- `style.css` — Ancient-stone UI styling, responsive layout, animations, and modal themes.
- `game.js` — Complete 2D canvas engine, collision world, two-node light network, dynamic sunlight, silhouette projection, glyph puzzle, desert wind & tide simulation, procedural Web Audio synthesizer, and *THE LAST LIGHT* final challenge.
