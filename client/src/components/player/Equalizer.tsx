import React, { useState, useRef } from 'react';
import { Power, Save, Trash2, Headphones } from 'lucide-react';
import { usePlayerStore } from '../../stores/playerStore';
import { useSignalStore } from '../../stores/signalStore';

const PRESETS: Record<string, number[]> = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Bass Boost': [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
  'Treble Boost': [0, 0, 0, 0, 0, 1, 3, 5, 6, 6],
  Rock: [4, 3, -1, -2, -1, 1, 3, 4, 4, 3],
  Pop: [-2, -1, 0, 2, 4, 4, 2, 0, -1, -2],
  Vocal: [-3, -2, 0, 3, 5, 5, 4, 2, 0, -2],
  Electronic: [5, 4, 1, 0, -2, 2, 1, 3, 4, 5],
};

// Calibrated 10-band approximate Harman-target correction profiles for popular headphones & IEMs
const AUTO_EQ_PROFILES: Record<string, number[]> = {
  'Sony WH-1000XM5': [-4, -3, -2, -1, 1, 2, 1, 2, 3, 1],
  'Sony WH-1000XM4': [-5, -4, -3, -1, 0, 2, 3, 2, 1, 0],
  'Apple AirPods Pro 2': [1, 0, -1, 0, 1, 0, -1, 1, 2, 1],
  'Sennheiser HD 600': [3, 2, 0, -1, 0, 0, -1, 0, 1, 2],
  'Sennheiser HD 650': [3, 2, -1, -1, 0, 0, 1, 2, 2, 3],
  'Audio-Technica ATH-M50x': [-1, -2, -2, 0, 2, 1, 0, -2, -1, 1],
  'Beyerdynamic DT 770 Pro': [-1, -2, 0, 1, 1, 0, 1, -3, -2, 0],
  'Bose QC45': [-2, -2, -1, 0, 1, 1, 0, -1, 0, 1],
  'Moondrop Chu II': [0, -1, -1, 0, 1, 0, -1, -1, 0, 1],
};

const CUSTOM_PRESETS_KEY = 'singularity_eq_custom_presets_v1';
const EQ_LABELS = ['32', '64', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];

function loadCustomPresets(): Record<string, number[]> {
  try {
    const raw = localStorage.getItem(CUSTOM_PRESETS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

export const Equalizer: React.FC = () => {
  const equalizerBands = usePlayerStore((state) => state.equalizerBands);
  const setEqualizerBands = usePlayerStore((state) => state.setEqualizerBands);
  const eqHeadroomDb = useSignalStore((s) => s.eqHeadroomDb);
  const contextSampleRate = useSignalStore((s) => s.contextSampleRate);

  const [activePreset, setActivePreset] = useState('Flat');
  const [bypassed, setBypassed] = useState(false);
  const [customPresets, setCustomPresets] = useState<Record<string, number[]>>(loadCustomPresets);
  const [savingName, setSavingName] = useState('');
  const [showSaveInput, setShowSaveInput] = useState(false);
  const savedBandsBeforeBypass = useRef<number[]>(PRESETS.Flat);

  const safeBands = equalizerBands.length === 10 ? equalizerBands : PRESETS.Flat;

  const handleBandChange = (index: number, val: number) => {
    setBypassed(false);
    const updated = [...safeBands];
    updated[index] = val;
    setEqualizerBands(updated);
    setActivePreset('Custom');
  };

  const handlePresetSelect = (presetName: string) => {
    setBypassed(false);
    setActivePreset(presetName);
    const target = PRESETS[presetName] || AUTO_EQ_PROFILES[presetName] || customPresets[presetName];
    if (target) {
      setEqualizerBands([...target]);
    }
  };

  const handleBypassToggle = () => {
    if (!bypassed) {
      savedBandsBeforeBypass.current = [...safeBands];
      setEqualizerBands([...PRESETS.Flat]);
      setBypassed(true);
    } else {
      setEqualizerBands([...savedBandsBeforeBypass.current]);
      setBypassed(false);
    }
  };

  const handleReset = () => {
    setBypassed(false);
    setActivePreset('Flat');
    setEqualizerBands([...PRESETS.Flat]);
  };

  const handleSaveCustom = () => {
    const clean = savingName.trim();
    if (!clean) return;
    const next = { ...customPresets, [clean]: [...safeBands] };
    setCustomPresets(next);
    try {
      localStorage.setItem(CUSTOM_PRESETS_KEY, JSON.stringify(next));
    } catch {}
    setActivePreset(clean);
    setSavingName('');
    setShowSaveInput(false);
  };

  const handleDeleteCustom = () => {
    if (!customPresets[activePreset]) return;
    const next = { ...customPresets };
    delete next[activePreset];
    setCustomPresets(next);
    try {
      localStorage.setItem(CUSTOM_PRESETS_KEY, JSON.stringify(next));
    } catch {}
    setActivePreset('Custom');
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="10-Band Equalizer and AutoEQ"
      className="p-6 rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-primary)] shadow-2xl flex flex-col gap-5 text-[var(--text-primary)] max-w-2xl w-full"
    >
      <div className="flex flex-wrap justify-between items-start gap-3 pr-8">
        <div>
          <h3 className="text-lg font-semibold tracking-tight flex items-center gap-2">
            10-Band Equalizer
            <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[var(--bg-tertiary)] border border-[var(--border-primary)] text-[var(--text-secondary)]">
              AutoEQ
            </span>
          </h3>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            ISO 1-octave peaking filters with RBJ peak headroom protection
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleBypassToggle}
            className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 transition-colors ${
              bypassed
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                : 'bg-[var(--bg-tertiary)] border-[var(--border-primary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
            title="A/B compare EQ vs flat bypass"
          >
            <Power className="w-3.5 h-3.5" />
            {bypassed ? 'Bypassed' : 'A/B'}
          </button>

          <select
            aria-label="Equalizer or AutoEQ headphone preset"
            value={activePreset}
            onChange={(e) => handlePresetSelect(e.target.value)}
            className="px-3 py-1.5 rounded-lg bg-[var(--bg-tertiary)] border border-[var(--border-primary)] text-xs text-[var(--text-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--primary)] cursor-pointer"
          >
            <optgroup label="Standard Presets">
              {Object.keys(PRESETS).map((preset) => (
                <option key={preset} value={preset}>{preset}</option>
              ))}
            </optgroup>
            <optgroup label="AutoEQ Headphone Profiles">
              {Object.keys(AUTO_EQ_PROFILES).map((profile) => (
                <option key={profile} value={profile}>{profile}</option>
              ))}
            </optgroup>
            {Object.keys(customPresets).length > 0 && (
              <optgroup label="Saved Custom">
                {Object.keys(customPresets).map((name) => (
                  <option key={name} value={name}>{name}</option>
                ))}
              </optgroup>
            )}
            {activePreset === 'Custom' && <option value="Custom">Custom</option>}
          </select>

          <button
            onClick={() => setShowSaveInput((v) => !v)}
            className="p-1.5 rounded-lg bg-[var(--bg-tertiary)] hover:bg-[var(--surface-hover)] border border-[var(--border-primary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            title="Save custom EQ preset"
            aria-label="Save custom EQ preset"
          >
            <Save className="w-3.5 h-3.5" />
          </button>

          {customPresets[activePreset] && (
            <button
              onClick={handleDeleteCustom}
              className="p-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 text-red-400 transition-colors"
              title="Delete saved preset"
              aria-label="Delete saved preset"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            onClick={handleReset}
            className="px-3 py-1.5 rounded-lg bg-[var(--bg-tertiary)] hover:bg-[var(--surface-hover)] border border-[var(--border-primary)] text-xs font-medium transition-colors"
          >
            Reset
          </button>
        </div>
      </div>

      {showSaveInput && (
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={savingName}
            onChange={(e) => setSavingName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleSaveCustom()}
            placeholder="Preset name (e.g., Night Listening)"
            className="flex-1 px-3 py-1.5 rounded-lg bg-[var(--bg-tertiary)] border border-[var(--border-primary)] text-xs text-[var(--text-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--primary)]"
          />
          <button
            onClick={handleSaveCustom}
            className="px-3 py-1.5 rounded-lg bg-[var(--primary)] text-white text-xs font-semibold hover:opacity-90 transition-opacity"
          >
            Save
          </button>
        </div>
      )}

      {/* EQ Sliders Grid */}
      <div className={`grid grid-cols-10 gap-2 sm:gap-3 h-52 items-end pt-3 transition-opacity ${bypassed ? 'opacity-45' : 'opacity-100'}`}>
        {safeBands.map((gain, idx) => (
          <div key={idx} className="flex flex-col items-center gap-2 h-full justify-end">
            <span className="text-[10px] font-mono text-[var(--text-secondary)]">
              {gain > 0 ? `+${gain}` : gain}
            </span>
            <div className="relative w-4 h-36 flex justify-center bg-[var(--bg-tertiary)] border border-[var(--border-primary)] rounded-full overflow-hidden">
              <input
                type="range"
                min="-12"
                max="12"
                step="0.5"
                value={gain}
                aria-label={`Equalizer frequency band ${EQ_LABELS[idx]} Hz gain`}
                aria-valuenow={gain}
                aria-valuemin={-12}
                aria-valuemax={12}
                onChange={(e) => handleBandChange(idx, parseFloat(e.target.value))}
                className="absolute w-32 h-4 origin-center -translate-y-16 cursor-pointer opacity-0"
                style={{ transform: 'rotate(-90deg) translateY(14px)', width: '130px' }}
              />
              <div
                className="absolute bottom-0 w-1.5 h-full bg-[var(--primary)] rounded-full origin-bottom transition-transform duration-75"
                style={{
                  transform: `scaleY(${(gain + 12) / 24})`,
                  opacity: gain === 0 ? 0.25 : 0.95,
                }}
              />
            </div>
            <span className="text-[10px] font-medium text-[var(--text-tertiary)]">{EQ_LABELS[idx]}</span>
          </div>
        ))}
      </div>

      {/* Live DSP Telemetry Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-[var(--text-tertiary)] border-t border-[var(--border-primary)] pt-3">
        <span className="flex items-center gap-1.5">
          <Headphones className="w-3.5 h-3.5" />
          32 Hz – 16 kHz · Preamp: {eqHeadroomDb > 0.05 ? `-${eqHeadroomDb.toFixed(1)} dB` : '0.0 dB (Unity)'}
        </span>
        <span>
          Output: {contextSampleRate ? `${(contextSampleRate / 1000).toFixed(1)} kHz` : 'Pending'} · Limiter: -1.0 dBFS
        </span>
      </div>
    </div>
  );
};
export default Equalizer;
