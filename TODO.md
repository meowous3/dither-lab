# TODO

## Technique Restructure
- Directional, noise-modulated, and edge-aware should be stackable effects on top of base techniques (intermediate/continuous), not mutually exclusive technique choices
- Base technique: intermediate or continuous
- Effects (toggleable, combinable): noise modulation, edge-aware, directional
- Significant type/UI refactor touching many files

## Continuous Technique Issues
- Continuous technique with ordered/pattern dithering + multi-color palettes still has pattern structure breaks at palette color boundaries
- The scalar bias + find-nearest approach doesn't align with palette color directions, causing stray dots and irregular patterns
- Intermediate (luminance-bracketing) fix doesn't apply to continuous since it uses a fundamentally different approach

## Curves Rework
- Curves should NOT be a separate blend mode — should be a modifier/effect that works on top of any blend mode
- Each layer has a priority curve (X = brightness, Y = priority)
- Original undithered image competes as an implicit layer — if no layer has high enough priority, original shows through
- Interpolation modes for ambiguous/overlapping priority zones (hard, soft, etc.)
- Per-pixel weight maps derived from curves, fed into whatever blend mode is active
- Per-channel (R/G/B) curve overrides for fine control

## Mixer Phases Remaining
- Region map (2D brightness×saturation paintable canvas) — deprioritized
- Polish (presets, URL serialization, bulk support, Web Workers, drag-and-drop layer reorder)
