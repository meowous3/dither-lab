import { useState, useCallback, useRef, useEffect } from 'react';
import { useDitherEngine } from './hooks/useDitherEngine';
import { useBulkImages } from './hooks/useBulkImages';
import { Preview } from './components/Preview';
import { MixerPanel } from './components/MixerPanel';
import { SourcePicker } from './components/SourcePicker';
import { GradientControls } from './components/GradientControls';
import { ImageAdjustmentsPanel } from './components/ImageAdjustments';
import { AlgorithmPicker } from './components/AlgorithmPicker';
import { TechniquePicker } from './components/TechniquePicker';
import { OutputControls } from './components/OutputControls';
import { DownloadBar } from './components/DownloadBar';
import { PaletteEditor } from './components/PaletteEditor';
import { PresetBar } from './components/PresetBar';
import { BulkCarousel } from './components/BulkCarousel';
import { BulkSettingsBar } from './components/BulkSettingsBar';
import { exportZip } from './lib/zip-export';
import { isGifFile } from './lib/gif-loader';
import type { DitherSettings } from './engine/bulk-types';
import type { DitherState } from './hooks/useDitherEngine';

function extractSettings(state: DitherState): DitherSettings {
  const { sourceType: _, imageBuffer: _b, alphaBuffer: _a, imageName: _n, width: _w, height: _h, ...settings } = state;
  return settings;
}

// --- Shareable URL (compact query params, non-defaults only) ---

function serializeToHash(state: DitherState): string {
  const p = new URLSearchParams();
  const { adjustments: adj } = state;
  const pairs: [string, unknown, unknown][] = [
    ['alg', state.algorithm, 'bayer8x8'],
    ['ds', state.ditherScale, 1],
    ['ps', state.patternScale, 1],
    ['cc', state.colorCount, 2],
    ['str', state.ditherStrength, 1],
    ['gc', state.gammaCorrection, false],
    ['tech', state.ditherTechnique, 'intermediate'],
    ['da', state.directionAngle, 0],
    ['cdm', state.colorDistanceMetric, 'euclidean-rgb'],
    ['csm', state.colorSelectionMode, 'nearest'],
    ['csp', state.colorSelectionParam, 1],
    ['par', state.pixelAspectRatio, 1],
    ['br', adj.brightness, 0],
    ['con', adj.contrast, 0],
    ['sat', adj.saturation, 0],
    ['hue', adj.hueRotate, 0],
    ['gam', adj.gamma, 1],
  ];
  for (const [key, val, def] of pairs) {
    if (val !== def) p.set(key, String(val));
  }
  // Gradient stops as compact format
  if (state.sourceType === 'gradient') {
    const g = state.gradient;
    if (g.type !== 'linear') p.set('gt', g.type);
    if (g.angle !== 135) p.set('ga', String(g.angle));
    if (g.colorSpace !== 'oklab') p.set('gcs', g.colorSpace);
    const stops = g.stops.map(s => `${s.position.toFixed(2)}:${s.color.r},${s.color.g},${s.color.b}`).join(';');
    p.set('gs', stops);
  }
  const str = p.toString();
  return str ? '#' + str : '';
}

function deserializeFromHash(hash: string): Partial<DitherState> | null {
  if (!hash || hash.length < 2) return null;
  try {
    const p = new URLSearchParams(hash.slice(1));
    const result: Partial<DitherState> = {};
    if (p.has('alg')) (result as any).algorithm = p.get('alg');
    if (p.has('ds')) (result as any).ditherScale = Number(p.get('ds'));
    if (p.has('ps')) (result as any).patternScale = Number(p.get('ps'));
    if (p.has('cc')) (result as any).colorCount = Number(p.get('cc'));
    if (p.has('str')) (result as any).ditherStrength = Number(p.get('str'));
    if (p.has('gc')) (result as any).gammaCorrection = p.get('gc') === 'true';
    if (p.has('tech')) (result as any).ditherTechnique = p.get('tech');
    if (p.has('da')) (result as any).directionAngle = Number(p.get('da'));
    if (p.has('cdm')) (result as any).colorDistanceMetric = p.get('cdm');
    if (p.has('csm')) (result as any).colorSelectionMode = p.get('csm');
    if (p.has('csp')) (result as any).colorSelectionParam = Number(p.get('csp'));
    if (p.has('par')) (result as any).pixelAspectRatio = Number(p.get('par'));

    const adj: any = {};
    if (p.has('br')) adj.brightness = Number(p.get('br'));
    if (p.has('con')) adj.contrast = Number(p.get('con'));
    if (p.has('sat')) adj.saturation = Number(p.get('sat'));
    if (p.has('hue')) adj.hueRotate = Number(p.get('hue'));
    if (p.has('gam')) adj.gamma = Number(p.get('gam'));
    if (Object.keys(adj).length > 0) {
      result.adjustments = { brightness: 0, contrast: 0, saturation: 0, hueRotate: 0, gamma: 1, ...adj };
    }

    // Gradient
    if (p.has('gs')) {
      const stops = p.get('gs')!.split(';').map(s => {
        const [pos, rgb] = s.split(':');
        const [r, g, b] = rgb.split(',').map(Number);
        return { position: Number(pos), color: { r, g, b } };
      });
      result.gradient = {
        type: (p.get('gt') || 'linear') as any,
        angle: Number(p.get('ga') || 135),
        colorSpace: (p.get('gcs') || 'oklab') as any,
        stops,
      };
    }
    return Object.keys(result).length > 0 ? result : null;
  } catch {
    return null;
  }
}

export function App() {
  const engine = useDitherEngine();
  const { state, result, rendering, update, updateGradient, uploadImage, loadBuffer, clearImage, undo, redo } = engine;
  const bulk = useBulkImages();
  const [locks, setLocks] = useState<Set<string>>(new Set());
  const [zipProgress, setZipProgress] = useState<{ current: number; total: number } | null>(null);
  const navigationRef = useRef(false);
  const initializedRef = useRef(false);

  // Restore state from URL hash on mount
  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;
    const restored = deserializeFromHash(window.location.hash);
    if (restored) {
      update(restored);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Update URL hash when settings change (debounced via debouncedState in engine)
  useEffect(() => {
    if (state.sourceType === 'image') return; // Don't serialize image state
    const hash = serializeToHash(state);
    if (hash) {
      window.history.replaceState(null, '', hash);
    }
  }, [state]);

  // Keyboard shortcuts for undo/redo
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          redo();
        } else {
          undo();
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [undo, redo]);

  const toggleLock = useCallback((key: string) => {
    setLocks((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  // Handle bulk image upload
  const handleUploadImages = useCallback(async (files: File[]) => {
    // Snapshot global settings when entering bulk mode
    if (!bulk.globalSettings) {
      bulk.snapshotGlobal(extractSettings(state));
    }

    const newImages = await bulk.addImages(files);
    if (newImages.length > 0 && bulk.images.length === 0) {
      const first = newImages[0];
      loadBuffer(first.buffer, first.width, first.height, first.name, first.alphaBuffer);
    }
  }, [bulk, state, loadBuffer]);

  // When active index changes, load the corresponding image into the engine
  const handleNavigate = useCallback((index: number) => {
    if (bulk.activeImage && result) {
      bulk.cacheResult(bulk.activeImage.id, result);
    }
    bulk.navigate(index);
    navigationRef.current = true;
  }, [bulk, result]);

  // Load image into engine when activeIndex changes
  useEffect(() => {
    if (!navigationRef.current) return;
    navigationRef.current = false;

    const img = bulk.activeImage;
    if (!img) return;

    const effective = bulk.getEffectiveSettings(img);
    if (effective) {
      update({ ...effective });
    }
    loadBuffer(img.buffer, img.width, img.height, img.name, img.alphaBuffer);
  }, [bulk.activeIndex]); // eslint-disable-line react-hooks/exhaustive-deps

  // After first bulk upload, load the first image
  const prevImagesLen = useRef(0);
  useEffect(() => {
    const prev = prevImagesLen.current;
    prevImagesLen.current = bulk.images.length;

    if (prev === 0 && bulk.images.length > 0) {
      const first = bulk.images[0];
      const effective = bulk.getEffectiveSettings(first);
      if (effective) {
        update({ ...effective });
      }
      loadBuffer(first.buffer, first.width, first.height, first.name, first.alphaBuffer);
    }
  }, [bulk.images.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Intercept settings changes in bulk mode to store overrides
  const handleUpdate = useCallback((partial: Partial<DitherState>) => {
    update(partial);

    if (bulk.bulkMode && bulk.activeImage) {
      const overrideKeys: Partial<DitherSettings> = {};
      const settingsKeys: (keyof DitherSettings)[] = [
        'gradient', 'adjustments', 'algorithm', 'ditherScale', 'patternScale', 'colorCount',
        'ditherStrength', 'gammaCorrection', 'imagePaletteMode',
        'palette', 'ditherTechnique', 'techniqueParams', 'directionAngle', 'alphaThreshold',
        'colorDistanceMetric', 'colorSelectionMode', 'colorSelectionParam', 'pixelAspectRatio',
      ];
      for (const key of settingsKeys) {
        if (key in partial) {
          (overrideKeys as any)[key] = (partial as any)[key];
        }
      }
      if (Object.keys(overrideKeys).length > 0) {
        bulk.setOverride(bulk.activeImage.id, overrideKeys);
      }
    }
  }, [update, bulk]);

  const handleApplyToAll = useCallback(() => {
    if (!bulk.activeImage) return;
    const effective = bulk.getEffectiveSettings(bulk.activeImage);
    if (effective) {
      bulk.snapshotGlobal(effective);
      bulk.clearOverrides();
    }
  }, [bulk]);

  const handleResetToGlobal = useCallback(() => {
    if (!bulk.activeImage) return;
    bulk.resetOverrides(bulk.activeImage.id);
    if (bulk.globalSettings) {
      update({ ...bulk.globalSettings });
    }
  }, [bulk, update]);

  const handleRemoveImage = useCallback(() => {
    if (!bulk.activeImage) return;
    const id = bulk.activeImage.id;
    const remaining = bulk.images.filter((img) => img.id !== id);

    bulk.removeImage(id);

    if (remaining.length === 0) {
      clearImage();
    } else if (remaining.length === 1) {
      const single = remaining[0];
      loadBuffer(single.buffer, single.width, single.height, single.name, single.alphaBuffer);
    } else {
      const nextIdx = Math.min(bulk.activeIndex, remaining.length - 1);
      const next = remaining[nextIdx];
      const effective = bulk.getEffectiveSettings(next);
      if (effective) update({ ...effective });
      loadBuffer(next.buffer, next.width, next.height, next.name, next.alphaBuffer);
    }
  }, [bulk, clearImage, loadBuffer, update]);

  const handleClearAll = useCallback(() => {
    bulk.clearAll();
    clearImage();
  }, [bulk, clearImage]);

  const handleDownloadZip = useCallback(async () => {
    if (bulk.images.length === 0) return;

    if (bulk.activeImage && result) {
      bulk.cacheResult(bulk.activeImage.id, result);
    }

    const globalSettings = bulk.globalSettings ?? extractSettings(state);
    setZipProgress({ current: 0, total: bulk.images.length });

    try {
      await exportZip(bulk.images, globalSettings, (current, total) => {
        setZipProgress({ current, total });
      });
    } finally {
      setZipProgress(null);
    }
  }, [bulk, result, state]);

  const handleSingleUpload = useCallback((file: File) => {
    if (isGifFile(file)) {
      // GIFs always go through bulk to handle frames
      handleUploadImages([file]);
    } else if (bulk.images.length > 0) {
      handleUploadImages([file]);
    } else {
      uploadImage(file);
    }
  }, [bulk.images.length, handleUploadImages, uploadImage]);

  const handleSelectGradient = useCallback(() => {
    if (bulk.images.length > 0) {
      bulk.clearAll();
    }
    clearImage();
  }, [bulk, clearImage]);

  return (
    <div className="app">
      <MixerPanel
        mixer={state.mixer}
        onUpdate={(mixer) => handleUpdate({ mixer })}
        currentAlgorithm={state.algorithm}
        currentTechnique={state.ditherTechnique}
        currentTechniqueParams={state.techniqueParams}
        currentDirectionAngle={state.directionAngle}
        currentDitherStrength={state.ditherStrength}
        currentDitherScale={state.ditherScale}
        currentPatternScale={state.patternScale}
      />
      <div className="panel-left">
        <Preview result={result} rendering={rendering} pixelAspectRatio={state.pixelAspectRatio} />
      </div>
      <div className="panel-right">
        <h1 className="app-title">webdither</h1>
        <SourcePicker
          sourceType={state.sourceType}
          imageName={state.imageName}
          imagePaletteMode={state.imagePaletteMode}
          onSelectGradient={handleSelectGradient}
          onUploadImage={handleSingleUpload}
          onUploadImages={handleUploadImages}
          onPaletteModeChange={(imagePaletteMode) => handleUpdate({ imagePaletteMode })}
          bulkCount={bulk.images.length > 1 ? bulk.images.length : undefined}
          locks={locks}
          toggleLock={toggleLock}
        />
        {bulk.bulkMode && bulk.activeImage && (
          <>
            <BulkCarousel
              imageName={bulk.activeImage.name}
              activeIndex={bulk.activeIndex}
              totalCount={bulk.images.length}
              onNavigate={handleNavigate}
              onRemove={handleRemoveImage}
              onClear={handleClearAll}
            />
            <BulkSettingsBar
              hasOverrides={Object.keys(bulk.activeImage.overrides).length > 0}
              onApplyToAll={handleApplyToAll}
              onResetToGlobal={handleResetToGlobal}
            />
          </>
        )}
        <PresetBar
          sourceType={state.sourceType}
          locks={locks}
          currentGradient={state.gradient}
          onApply={(partial) => {
            handleUpdate(partial);
          }}
        />
        {state.sourceType === 'gradient' && (
          <GradientControls
            gradient={state.gradient}
            onUpdate={updateGradient}
            locks={locks}
            toggleLock={toggleLock}
          />
        )}
        <ImageAdjustmentsPanel
          adjustments={state.adjustments}
          onUpdate={(adjustments) => handleUpdate({ adjustments })}
        />
        {!state.mixer.enabled && (
          <>
            <AlgorithmPicker
              value={state.algorithm}
              onChange={(algorithm) => handleUpdate({ algorithm })}
              locks={locks}
              toggleLock={toggleLock}
            />
            <TechniquePicker
              value={state.ditherTechnique}
              directionAngle={state.directionAngle}
              techniqueParams={state.techniqueParams}
              onChange={(ditherTechnique) => handleUpdate({ ditherTechnique })}
              onAngleChange={(directionAngle) => handleUpdate({ directionAngle })}
              onParamsChange={(techniqueParams) => handleUpdate({ techniqueParams })}
              locks={locks}
              toggleLock={toggleLock}
            />
          </>
        )}
        <OutputControls
          width={state.width}
          height={state.height}
          sourceType={state.sourceType}
          imagePaletteMode={state.imagePaletteMode}
          algorithm={state.algorithm}
          ditherScale={state.ditherScale}
          patternScale={state.patternScale}
          colorCount={state.colorCount}
          ditherStrength={state.ditherStrength}
          gammaCorrection={state.gammaCorrection}
          alphaThreshold={state.alphaThreshold}
          hasAlpha={state.alphaBuffer != null}
          colorDistanceMetric={state.colorDistanceMetric}
          colorSelectionMode={state.colorSelectionMode}
          colorSelectionParam={state.colorSelectionParam}
          pixelAspectRatio={state.pixelAspectRatio}
          mixerActive={state.mixer.enabled}
          perLayerColorSelection={state.mixer.perLayerColorSelection}
          onTogglePerLayerColor={() => {
            const mixer = { ...state.mixer };
            const enabling = !mixer.perLayerColorSelection;
            mixer.perLayerColorSelection = enabling;
            if (enabling) {
              // Copy current main settings to all layers
              mixer.layers = mixer.layers.map(l => ({
                ...l,
                colorDistanceMetric: state.colorDistanceMetric,
                colorSelectionMode: state.colorSelectionMode,
                colorSelectionParam: state.colorSelectionParam,
              }));
            }
            handleUpdate({ mixer });
          }}
          hasCustomPalette={state.palette !== undefined}
          customPaletteCount={state.palette?.length ?? 0}
          onUpdate={handleUpdate}
          locks={locks}
          toggleLock={toggleLock}
        />
        <PaletteEditor
          palette={state.palette}
          generatedPalette={result?.palette ?? []}
          onUpdate={(palette) => handleUpdate({ palette })}
          locks={locks}
          toggleLock={toggleLock}
        />
        <DownloadBar
          result={result}
          colorCount={state.colorCount}
          bulkMode={bulk.bulkMode}
          onDownloadZip={handleDownloadZip}
          zipProgress={zipProgress}
          imageName={state.imageName}
        />
      </div>
    </div>
  );
}
