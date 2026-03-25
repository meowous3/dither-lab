import { useState, useRef, useCallback, useEffect } from 'react';
import type { Color } from '../engine/types';
import { CollapsibleGroup } from './CollapsibleGroup';
import { LockToggle } from './LockToggle';
import { CustomDropdown } from './CustomDropdown';
import { loadImageFile } from '../lib/image-loader';
import { medianCutPalette, kmeansPalette, octreePalette, popularityPalette } from '../engine/palette-extraction';
import { PRESET_PALETTES, generateWebSafePalette } from '../engine/dither';

type ExtractionAlgorithm = 'median-cut' | 'k-means' | 'octree' | 'popularity';
type SortMode = 'luminance' | 'hue' | 'saturation' | 'warmth';

interface PaletteEditorProps {
  palette: Color[] | undefined;
  generatedPalette: Color[]; // the auto-generated palette from the engine
  onUpdate: (palette: Color[] | undefined) => void;
  locks: Set<string>;
  toggleLock: (key: string) => void;
}

interface SavedPreset { name: string; colors: Color[] }

const STORAGE_KEY = 'webdither-saved-palettes';

function loadSavedPresets(): SavedPreset[] {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]'); }
  catch { return []; }
}

function persistPresets(presets: SavedPreset[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(presets));
}

const BUILTIN_PRESETS: SavedPreset[] = [
  { name: '1-bit', colors: [{ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 }] },
  { name: 'CGA', colors: PRESET_PALETTES.cga },
  { name: 'Game Boy', colors: PRESET_PALETTES.gameboy },
  { name: 'C64', colors: PRESET_PALETTES.commodore64 },
  { name: 'NES', colors: PRESET_PALETTES.nes },
  { name: 'PICO-8', colors: PRESET_PALETTES.pico8 },
  { name: 'PC-9801', colors: PRESET_PALETTES.pc9801 },
  { name: 'Web Safe', colors: generateWebSafePalette() },
  { name: 'Sepia', colors: Array.from({ length: 8 }, (_, i) => { const t = i / 7; return { r: Math.round(t * 215 + (1 - t) * 30), g: Math.round(t * 175 + (1 - t) * 15), b: Math.round(t * 130 + (1 - t) * 5) }; }) },
  { name: 'Grayscale', colors: Array.from({ length: 8 }, (_, i) => { const v = Math.round(i / 7 * 255); return { r: v, g: v, b: v }; }) },
];

function colorToHex(c: Color): string {
  return '#' + [c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, '0')).join('');
}

function extract(buffer: Float32Array, width: number, height: number, count: number, algo: ExtractionAlgorithm): Color[] {
  switch (algo) {
    case 'median-cut': return medianCutPalette(buffer, width, height, count);
    case 'k-means': return kmeansPalette(buffer, width, height, count);
    case 'octree': return octreePalette(buffer, width, height, count);
    case 'popularity': return popularityPalette(buffer, width, height, count);
  }
}

function lumVal(c: Color) { return 0.299 * c.r + 0.587 * c.g + 0.114 * c.b; }
function hueVal(c: Color) {
  const r = c.r / 255, g = c.g / 255, b = c.b / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  if (max === min) return 0;
  const d = max - min;
  if (max === r) return (((g - b) / d + 6) % 6) * 60;
  if (max === g) return ((b - r) / d + 2) * 60;
  return ((r - g) / d + 4) * 60;
}
function satVal(c: Color) {
  const max = Math.max(c.r, c.g, c.b), min = Math.min(c.r, c.g, c.b);
  return max === 0 ? 0 : (max - min) / max;
}
function warmVal(c: Color) { return c.r * 2 + c.g - c.b * 2; }

function sortColors(colors: Color[], mode: SortMode): Color[] {
  const sorted = [...colors];
  switch (mode) {
    case 'luminance': sorted.sort((a, b) => lumVal(a) - lumVal(b)); break;
    case 'hue': sorted.sort((a, b) => hueVal(a) - hueVal(b)); break;
    case 'saturation': sorted.sort((a, b) => satVal(a) - satVal(b)); break;
    case 'warmth': sorted.sort((a, b) => warmVal(a) - warmVal(b)); break;
  }
  return sorted;
}

export function PaletteEditor({ palette, generatedPalette, onUpdate, locks, toggleLock }: PaletteEditorProps) {
  const [enabled, setEnabled] = useState(!!palette);
  const [forceOpen, setForceOpen] = useState<boolean | undefined>(undefined);
  const [savedPresets, setSavedPresets] = useState<SavedPreset[]>(loadSavedPresets);

  // Image extraction
  const fileRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [sourceImage, setSourceImage] = useState<{ name: string; buffer: Float32Array; width: number; height: number; thumbUrl: string } | null>(null);
  const [extractAlgo, setExtractAlgo] = useState<ExtractionAlgorithm>('median-cut');
  const [extractCount, setExtractCount] = useState(8);

  // Drag reorder
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  // Grid color picker
  const gridPickerRef = useRef<HTMLInputElement>(null);
  const [editingIdx, setEditingIdx] = useState<number | null>(null);

  const toggle = () => {
    const next = !enabled;
    setEnabled(next);
    setForceOpen(next ? true : false);
    // Clear forceOpen after it takes effect
    setTimeout(() => setForceOpen(undefined), 0);
    if (next && !palette) {
      onUpdate(generatedPalette.length > 0 ? [...generatedPalette] : BUILTIN_PRESETS[0].colors);
    } else if (!next) {
      onUpdate(undefined);
    }
  };

  // Live extraction
  useEffect(() => {
    if (!sourceImage) return;
    const colors = extract(sourceImage.buffer, sourceImage.width, sourceImage.height, Math.max(2, extractCount), extractAlgo);
    onUpdate(colors);
  }, [sourceImage, extractAlgo, extractCount]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadSource = useCallback((file: File) => {
    const thumbUrl = URL.createObjectURL(file);
    loadImageFile(file).then((loaded) => {
      setSourceImage({ name: loaded.name, buffer: loaded.buffer, width: loaded.width, height: loaded.height, thumbUrl });
      setEnabled(true);
    });
  }, []);

  const clearSource = () => {
    if (sourceImage?.thumbUrl) URL.revokeObjectURL(sourceImage.thumbUrl);
    setSourceImage(null);
  };

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith('image/'));
    if (file) loadSource(file);
  }, [loadSource]);

  const updateColor = (i: number, hex: string) => {
    if (!palette) return;
    const next = [...palette];
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    if (m) next[i] = { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) };
    onUpdate(next);
  };

  const addColor = () => {
    if (!palette || palette.length >= 64) return;
    onUpdate([...palette, { r: 128, g: 128, b: 128 }]);
  };

  const removeColor = (i: number) => {
    if (!palette || palette.length <= 2) return;
    onUpdate(palette.filter((_, j) => j !== i));
  };

  const applySort = (mode: SortMode) => {
    if (!palette) return;
    onUpdate(sortColors(palette, mode));
  };

  const handleDragStart = (i: number) => setDragIdx(i);
  const handleDragOver = (e: React.DragEvent) => e.preventDefault();
  const handleDropReorder = (targetIdx: number) => {
    if (dragIdx === null || dragIdx === targetIdx || !palette) return;
    const next = [...palette];
    const [moved] = next.splice(dragIdx, 1);
    next.splice(targetIdx, 0, moved);
    onUpdate(next);
    setDragIdx(null);
  };
  const handleDragEnd = () => setDragIdx(null);

  const savePalette = () => {
    if (!palette) return;
    const name = prompt('Preset name:');
    if (!name) return;
    const next = [...savedPresets, { name, colors: [...palette] }];
    setSavedPresets(next);
    persistPresets(next);
  };

  const deleteSaved = (i: number) => {
    const next = savedPresets.filter((_, j) => j !== i);
    setSavedPresets(next);
    persistPresets(next);
  };

  const applyPreset = (value: string) => {
    if (!value) return;
    if (value.startsWith('builtin:')) {
      const idx = Number(value.slice(8));
      onUpdate([...BUILTIN_PRESETS[idx].colors]);
      setEnabled(true);
    } else if (value.startsWith('saved:')) {
      const idx = Number(value.slice(6));
      onUpdate([...savedPresets[idx].colors]);
      setEnabled(true);
    }
  };

  const allPresets = [
    ...BUILTIN_PRESETS.map((p, i) => ({ label: p.name, value: `builtin:${i}`, colors: p.colors })),
    ...savedPresets.map((p, i) => ({ label: p.name, value: `saved:${i}`, colors: p.colors })),
  ];

  const displayPalette = palette ?? (generatedPalette.length > 0 ? generatedPalette : null);

  const headerControls = (
    <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
      <LockToggle locked={locks.has('palette')} onToggle={() => toggleLock('palette')} />
      <button onClick={(e) => { e.stopPropagation(); toggle(); }} className={`toggle-btn ${enabled ? 'active' : ''}`}>
        {enabled ? 'ON' : 'OFF'}
      </button>
    </span>
  );

  return (
    <CollapsibleGroup title="Custom Palette" defaultOpen={!!palette} forceOpen={forceOpen} headerRight={headerControls} onToggle={(open) => {
      if (open && !enabled) {
        setEnabled(true);
        if (!palette) {
          onUpdate(generatedPalette.length > 0 ? [...generatedPalette] : BUILTIN_PRESETS[0].colors);
        }
      }
    }}>
      {enabled && (
        <>
          {/* Preset dropdown */}
          <div className="palette-toolbar">
            <CustomDropdown
              placeholder="Load preset..."
              groups={[
                {
                  label: 'Built-in',
                  items: BUILTIN_PRESETS.map((p, i) => ({
                    label: `${p.name} (${p.colors.length})`,
                    value: `builtin:${i}`,
                    swatches: p.colors.map(colorToHex),
                  })),
                },
                {
                  label: 'Saved',
                  items: savedPresets.map((p, i) => ({
                    label: `${p.name} (${p.colors.length})`,
                    value: `saved:${i}`,
                    swatches: p.colors.map(colorToHex),
                    right: <button className="stop-remove" onClick={() => deleteSaved(i)}>&times;</button>,
                  })),
                },
              ]}
              onSelect={applyPreset}
            />
            {palette && <button onClick={savePalette} className="palette-save-btn">Save</button>}
          </div>

          {/* Extract from image */}
          <div
            className={`source-dropzone ${dragging ? 'dragging' : ''}`}
            onDrop={handleDrop}
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onClick={() => fileRef.current?.click()}
          >
            {sourceImage ? (
              <div className="palette-source-preview">
                <img src={sourceImage.thumbUrl} alt="" className="palette-source-thumb" />
                <span className="source-filename">{sourceImage.name}</span>
                <button className="stop-remove" onClick={(e) => { e.stopPropagation(); clearSource(); }}>&times;</button>
              </div>
            ) : (
              <span className="source-hint">Extract from image (drop or click)</span>
            )}
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) loadSource(file);
              e.target.value = '';
            }}
          />

          {/* Extraction settings */}
          {sourceImage && (
            <>
              <label>
                Algorithm
                <select value={extractAlgo} onChange={(e) => setExtractAlgo(e.target.value as ExtractionAlgorithm)}>
                  <option value="median-cut">Median Cut</option>
                  <option value="k-means">K-Means</option>
                  <option value="octree">Octree</option>
                  <option value="popularity">Popularity</option>
                </select>
              </label>
              <label>
                Extract Colors
                <div className="range-row">
                  <input type="range" min={2} max={64} value={extractCount} onChange={(e) => setExtractCount(Number(e.target.value))} />
                  <span className="range-value">{extractCount}</span>
                </div>
              </label>
            </>
          )}

          {/* Sort buttons */}
          {displayPalette && displayPalette.length > 1 && (
            <div className="palette-sort-row">
              <span className="palette-sort-label">Sort:</span>
              <button onClick={() => applySort('luminance')}>Lum</button>
              <button onClick={() => applySort('hue')}>Hue</button>
              <button onClick={() => applySort('saturation')}>Sat</button>
              <button onClick={() => applySort('warmth')}>Warm</button>
            </div>
          )}

          {/* Color grid */}
          {displayPalette && (
            <>
              <div className="palette-grid">
                {displayPalette.map((c, i) => (
                  <div
                    key={i}
                    className={`palette-grid-swatch ${dragIdx === i ? 'dragging' : ''} ${!palette ? 'readonly' : ''}`}
                    style={{ backgroundColor: colorToHex(c) }}
                    title={colorToHex(c)}
                    draggable={!!palette}
                    onDragStart={() => handleDragStart(i)}
                    onDragOver={handleDragOver}
                    onDrop={() => handleDropReorder(i)}
                    onDragEnd={handleDragEnd}
                    onClick={() => {
                      if (!palette) return;
                      setEditingIdx(i);
                      setTimeout(() => gridPickerRef.current?.click(), 0);
                    }}
                  >
                    {palette && palette.length > 2 && (
                      <span className="grid-swatch-remove" onClick={(e) => { e.stopPropagation(); removeColor(i); }}>&times;</span>
                    )}
                  </div>
                ))}
                {palette && palette.length < 64 && (
                  <div className="palette-grid-swatch palette-grid-add" onClick={addColor}>+</div>
                )}
              </div>
              {palette && (
                <input
                  ref={gridPickerRef}
                  type="color"
                  className="grid-color-picker-hidden"
                  value={editingIdx !== null && palette[editingIdx] ? colorToHex(palette[editingIdx]) : '#808080'}
                  onChange={(e) => {
                    if (editingIdx !== null) updateColor(editingIdx, e.target.value);
                  }}
                />
              )}
            </>
          )}
        </>
      )}
    </CollapsibleGroup>
  );
}
