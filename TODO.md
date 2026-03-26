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

## Mixer Phases Remaining
- Phase 4: Region map (2D brightness×saturation paintable canvas) + Curves (SVG transfer function editor)
- Phase 5: Polish (presets, URL serialization, bulk support, Web Workers, drag-and-drop layer reorder)
