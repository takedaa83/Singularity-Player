/**
 * Pure TypeScript port of the Shazam audio fingerprinting algorithm (DejaVu signature format).
 * Derived from the Metrolist Kotlin generator.
 */

const SAMPLE_RATE = 16000;
const FFT_SIZE = 2048;
const FFT_OUTPUT_SIZE = 1025; // FFT_SIZE / 2 + 1
const MAX_PEAKS = 255;
const MAX_TIME_SECONDS = 12.0;
const RING_BUF_SIZE = 256;

const BAND_250_520 = 0;
const BAND_520_1450 = 1;
const BAND_1450_3500 = 2;
const BAND_3500_5500 = 3;

// Precompute Hanning window values & FFT twiddle / bit-reversal tables once
const HANNING = new Float64Array(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) {
  HANNING[i] = 0.5 * (1.0 - Math.cos((2.0 * Math.PI * (i + 1)) / 2049.0));
}

const BIT_REVERSE = new Uint16Array(FFT_SIZE);
{
  let j = 0;
  for (let i = 1; i < FFT_SIZE; i++) {
    let bit = FFT_SIZE >>> 1;
    while (j & bit) {
      j ^= bit;
      bit >>>= 1;
    }
    j ^= bit;
    BIT_REVERSE[i] = j;
  }
}

const TWIDDLE_COS = new Float64Array(FFT_SIZE);
const TWIDDLE_SIN = new Float64Array(FFT_SIZE);
for (let len = 2; len <= FFT_SIZE; len <<= 1) {
  const halfLen = len >>> 1;
  const ang = -Math.PI / halfLen;
  const baseOffset = halfLen;
  for (let k = 0; k < halfLen; k++) {
    TWIDDLE_COS[baseOffset + k] = Math.cos(ang * k);
    TWIDDLE_SIN[baseOffset + k] = Math.sin(ang * k);
  }
}

// Reusable scratch buffers (zero per-frame heap allocations during signature generation)
const FFT_RE = new Float64Array(FFT_SIZE);
const FFT_IM = new Float64Array(FFT_SIZE);
const FFT_MAG = new Float64Array(FFT_OUTPUT_SIZE);
const FFT_WINDOWED = new Float64Array(FFT_SIZE);
const SPREAD_SCRATCH = new Float64Array(FFT_OUTPUT_SIZE);

class CRC32 {
  private static table: Int32Array = CRC32.makeTable();

  private static makeTable(): Int32Array {
    const table = new Int32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let j = 0; j < 8; j++) {
        if (c & 1) {
          c = 0xedb88320 ^ (c >>> 1);
        } else {
          c = c >>> 1;
        }
      }
      table[i] = c;
    }
    return table;
  }

  private crc = 0xffffffff;

  update(bytes: Uint8Array, offset: number, length: number) {
    let crc = this.crc;
    for (let i = offset; i < offset + length; i++) {
      crc = (crc >>> 8) ^ CRC32.table[(crc ^ bytes[i]) & 0xff];
    }
    this.crc = crc;
  }

  getValue(): number {
    return (this.crc ^ 0xffffffff) >>> 0;
  }
}

class ByteBuilder {
  private bytes: number[] = [];

  write(byte: number) {
    this.bytes.push(byte & 0xff);
  }

  writeUint16LE(value: number) {
    this.bytes.push(value & 0xff);
    this.bytes.push((value >>> 8) & 0xff);
  }

  writeUint32LE(value: number) {
    this.bytes.push(value & 0xff);
    this.bytes.push((value >>> 8) & 0xff);
    this.bytes.push((value >>> 16) & 0xff);
    this.bytes.push((value >>> 24) & 0xff);
  }

  writeBytes(arr: Uint8Array) {
    for (let i = 0; i < arr.length; i++) {
      this.bytes.push(arr[i]);
    }
  }

  toArray(): Uint8Array {
    return new Uint8Array(this.bytes);
  }
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function computeRfftInPlace(windowed: Float64Array, outMagnitudes: Float64Array): void {
  const n = FFT_SIZE;
  const re = FFT_RE;
  const im = FFT_IM;

  for (let i = 0; i < n; i++) {
    const j = BIT_REVERSE[i];
    re[j] = windowed[i];
    im[j] = 0.0;
  }

  for (let len = 2; len <= n; len <<= 1) {
    const halfLen = len >>> 1;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < halfLen; k++) {
        const u = i + k;
        const v = u + halfLen;
        const wRe = TWIDDLE_COS[halfLen + k];
        const wIm = TWIDDLE_SIN[halfLen + k];
        const evenRe = re[u];
        const evenIm = im[u];
        const oddRe = re[v] * wRe - im[v] * wIm;
        const oddIm = re[v] * wIm + im[v] * wRe;
        re[u] = evenRe + oddRe;
        im[u] = evenIm + oddIm;
        re[v] = evenRe - oddRe;
        im[v] = evenIm - oddIm;
      }
    }
  }

  const scaleFactor = 1.0 / 131072; // 1 / 2^17
  const minVal = 1e-10;
  for (let idx = 0; idx < FFT_OUTPUT_SIZE; idx++) {
    const r = re[idx];
    const img = im[idx];
    const mag = (r * r + img * img) * scaleFactor;
    outMagnitudes[idx] = mag < minVal ? minVal : mag;
  }
}

interface FrequencyPeak {
  fftPassNumber: number;
  peakMagnitude: number;
  correctedPeakFrequencyBin: number;
}

class SignatureGeneratorState {
  private samplesRing = new Int16Array(FFT_SIZE);
  private samplesPos = 0;

  private fftOutputs = Array.from({ length: RING_BUF_SIZE }, () => new Float64Array(FFT_OUTPUT_SIZE));
  private fftPos = 0;
  private fftNumWritten = 0;

  private spreadFfts = Array.from({ length: RING_BUF_SIZE }, () => new Float64Array(FFT_OUTPUT_SIZE));
  private spreadPos = 0;
  private spreadNumWritten = 0;

  private numSamples = 0;

  private bandPeaks: FrequencyPeak[][] = Array.from({ length: 4 }, () => []);
  private totalPeaks = 0;

  process(pcm: Int16Array): string {
    let offset = 0;
    while (offset + 128 <= pcm.length) {
      const elapsedSec = this.numSamples / SAMPLE_RATE;
      if (elapsedSec >= MAX_TIME_SECONDS && this.totalPeaks >= MAX_PEAKS) break;

      this.numSamples += 128;
      this.feedSamples(pcm, offset, 128);
      this.doFFT();
      this.doPeakSpreadingAndRecognition();
      offset += 128;
    }
    return this.encodeSignature();
  }

  private feedSamples(pcm: Int16Array, start: number, count: number) {
    for (let k = start; k < start + count; k++) {
      this.samplesRing[this.samplesPos] = pcm[k];
      this.samplesPos = (this.samplesPos + 1) % FFT_SIZE;
    }
  }

  private doFFT() {
    for (let i = 0; i < FFT_SIZE; i++) {
      FFT_WINDOWED[i] = this.samplesRing[(this.samplesPos + i) % FFT_SIZE] * HANNING[i];
    }
    computeRfftInPlace(FFT_WINDOWED, FFT_MAG);
    this.fftOutputs[this.fftPos].set(FFT_MAG);
    this.fftPos = (this.fftPos + 1) % RING_BUF_SIZE;
    this.fftNumWritten++;
  }

  private doPeakSpreadingAndRecognition() {
    this.doPeakSpreading();
    if (this.spreadNumWritten >= 47) {
      this.doPeakRecognition();
    }
  }

  private doPeakSpreading() {
    const lastFftIdx = (this.fftPos - 1 + RING_BUF_SIZE) % RING_BUF_SIZE;
    const spread = SPREAD_SCRATCH;
    spread.set(this.fftOutputs[lastFftIdx]);

    for (let pos = 0; pos < FFT_OUTPUT_SIZE - 2; pos++) {
      spread[pos] = Math.max(spread[pos], spread[pos + 1], spread[pos + 2]);
    }

    for (let pos = 0; pos < FFT_OUTPUT_SIZE; pos++) {
      let maxVal = spread[pos];
      for (const offset of [-1, -3, -6]) {
        const idx = ((this.spreadPos + offset) % RING_BUF_SIZE + RING_BUF_SIZE) % RING_BUF_SIZE;
        const oldVal = this.spreadFfts[idx][pos];
        if (oldVal > maxVal) maxVal = oldVal;
        this.spreadFfts[idx][pos] = maxVal;
      }
    }

    this.spreadFfts[this.spreadPos].set(spread);
    this.spreadPos = (this.spreadPos + 1) % RING_BUF_SIZE;
    this.spreadNumWritten++;
  }

  private doPeakRecognition() {
    const fftMinus46 = this.fftOutputs[(this.fftPos - 46 + RING_BUF_SIZE * 2) % RING_BUF_SIZE];
    const spreadMinus49 = this.spreadFfts[(this.spreadPos - 49 + RING_BUF_SIZE * 2) % RING_BUF_SIZE];

    const otherOffsets = [-53, -45, 165, 172, 179, 186, 193, 200, 214, 221, 228, 235, 242, 249];

    for (let binPos = 10; binPos < FFT_OUTPUT_SIZE - 8; binPos++) {
      const fftVal = fftMinus46[binPos];
      if (fftVal < 1.0 / 64.0 || fftVal < spreadMinus49[binPos]) continue;

      let maxNeighborSpread49 = 0.0;
      for (const neighborOffset of [-10, -7, -4, -3, 1, 2, 5, 8]) {
        const v = spreadMinus49[binPos + neighborOffset];
        if (v > maxNeighborSpread49) maxNeighborSpread49 = v;
      }
      if (fftVal <= maxNeighborSpread49) continue;

      let maxNeighborOther = maxNeighborSpread49;
      for (const otherOffset of otherOffsets) {
        const spreadIdx = ((this.spreadPos + otherOffset) % RING_BUF_SIZE + RING_BUF_SIZE) % RING_BUF_SIZE;
        const v = this.spreadFfts[spreadIdx][binPos - 1];
        if (v > maxNeighborOther) maxNeighborOther = v;
      }
      if (fftVal <= maxNeighborOther) continue;

      const fftNumber = this.spreadNumWritten - 46;

      const peakMag = Math.log(Math.max(1.0 / 64.0, fftVal)) * 1477.3 + 6144;
      const peakMagBefore = Math.log(Math.max(1.0 / 64.0, fftMinus46[binPos - 1])) * 1477.3 + 6144;
      const peakMagAfter = Math.log(Math.max(1.0 / 64.0, fftMinus46[binPos + 1])) * 1477.3 + 6144;

      const peakVariation1 = peakMag * 2 - peakMagBefore - peakMagAfter;
      const peakVariation2 = (peakMagAfter - peakMagBefore) * 32 / peakVariation1;

      const correctedBin = binPos * 64.0 + peakVariation2;
      const frequencyHz = correctedBin * (16000.0 / 2.0 / 1024.0 / 64.0);

      let band = -1;
      if (frequencyHz < 250.0) continue;
      else if (frequencyHz < 520.0) band = BAND_250_520;
      else if (frequencyHz < 1450.0) band = BAND_520_1450;
      else if (frequencyHz < 3500.0) band = BAND_1450_3500;
      else if (frequencyHz <= 5500.0) band = BAND_3500_5500;
      else continue;

      this.bandPeaks[band].push({
        fftPassNumber: fftNumber,
        peakMagnitude: Math.floor(peakMag),
        correctedPeakFrequencyBin: Math.floor(correctedBin)
      });
      this.totalPeaks++;
    }
  }

  private encodeSignature(): string {
    const contentsStream = new ByteBuilder();

    for (let bandId = 0; bandId <= 3; bandId++) {
      const peaks = this.bandPeaks[bandId];
      if (peaks.length === 0) continue;

      const peakBuf = new ByteBuilder();
      let prevFftPassNumber = 0;

      for (const peak of peaks) {
        const diff = peak.fftPassNumber - prevFftPassNumber;
        if (diff >= 255) {
          peakBuf.write(0xff);
          peakBuf.writeUint32LE(peak.fftPassNumber);
          prevFftPassNumber = peak.fftPassNumber;
        }
        peakBuf.write(peak.fftPassNumber - prevFftPassNumber);
        peakBuf.writeUint16LE(peak.peakMagnitude);
        peakBuf.writeUint16LE(peak.correctedPeakFrequencyBin);
        prevFftPassNumber = peak.fftPassNumber;
      }

      const peakBytes = peakBuf.toArray();

      contentsStream.writeUint32LE(0x60030040 + bandId);
      contentsStream.writeUint32LE(peakBytes.length);
      contentsStream.writeBytes(peakBytes);

      const padBytes = (4 - (peakBytes.length % 4)) % 4;
      for (let p = 0; p < padBytes; p++) {
        contentsStream.write(0);
      }
    }

    const contents = contentsStream.toArray();
    const sizeMinusHeader = contents.length + 8;
    const samplesAndOffset = Math.floor(this.numSamples + SAMPLE_RATE * 0.24);

    const header = new ByteBuilder();
    header.writeUint32LE(0xcafe2580 | 0);
    header.writeUint32LE(0); // crc32 placeholder
    header.writeUint32LE(sizeMinusHeader);
    header.writeUint32LE(0x94119c00 | 0);
    header.writeUint32LE(0);
    header.writeUint32LE(0);
    header.writeUint32LE(0);
    header.writeUint32LE(3 << 27);
    header.writeUint32LE(0);
    header.writeUint32LE(0);
    header.writeUint32LE(samplesAndOffset);
    header.writeUint32LE((15 << 19) + 0x40000);

    const fullBuf = new ByteBuilder();
    fullBuf.writeBytes(header.toArray());
    fullBuf.writeUint32LE(0x40000000);
    fullBuf.writeUint32LE(contents.length + 8);
    fullBuf.writeBytes(contents);

    const fullBytes = fullBuf.toArray();

    const crc = new CRC32();
    crc.update(fullBytes, 8, fullBytes.length - 8);
    const crc32Value = crc.getValue();

    fullBytes[4] = crc32Value & 0xff;
    fullBytes[5] = (crc32Value >>> 8) & 0xff;
    fullBytes[6] = (crc32Value >>> 16) & 0xff;
    fullBytes[7] = (crc32Value >>> 24) & 0xff;

    const base64 = uint8ArrayToBase64(fullBytes);
    return `data:audio/vnd.shazam.sig;base64,${base64}`;
  }
}

/**
 * Generates a Shazam-compatible audio signature from 16-bit PCM mono samples (16kHz).
 */
export function generateShazamSignature(samples: Int16Array): string {
  if (samples.length < 2) {
    throw new Error('samples must be a non-empty Int16Array');
  }
  const state = new SignatureGeneratorState();
  return state.process(samples);
}

/**
 * Converts an AudioBuffer (any sample rate/channel count) to 16kHz mono Int16 PCM
 * and produces a Shazam signature.
 */
export function generateSignatureFromBuffer(buffer: AudioBuffer): string {
  const targetSampleRate = 16000;
  const numChannels = buffer.numberOfChannels;
  const srcSampleRate = buffer.sampleRate;
  const srcLength = buffer.length;

  const resampleRatio = targetSampleRate / srcSampleRate;
  const targetLength = Math.max(2, Math.floor(srcLength * resampleRatio));
  const pcm16 = new Int16Array(targetLength);

  // Hoist channel Float32Array references once outside the sample loop
  const channels: Float32Array[] = new Array(numChannels);
  for (let ch = 0; ch < numChannels; ch++) {
    channels[ch] = buffer.getChannelData(ch);
  }

  for (let i = 0; i < targetLength; i++) {
    const srcIndex = Math.min(srcLength - 1, Math.floor(i / resampleRatio));
    let sample = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      sample += channels[ch][srcIndex];
    }
    sample = (sample / numChannels) * 32767;
    pcm16[i] = Math.max(-32768, Math.min(32767, Math.round(sample)));
  }

  return generateShazamSignature(pcm16);
}

/**
 * Compares two Shazam signatures and returns a match confidence score (0 - 100).
 */
export function matchSignature(sigA: string, sigB: string): number {
  if (!sigA || !sigB) return 0;
  if (sigA === sigB) return 100;

  const rawA = sigA.replace(/^data:.*?;base64,/, '');
  const rawB = sigB.replace(/^data:.*?;base64,/, '');

  try {
    const binA = atob(rawA);
    const binB = atob(rawB);
    const minLen = Math.min(binA.length, binB.length);
    if (minLen === 0) return 0;

    // Offset-histogram alignment over 4-byte shingles (tolerant to timing shifts between clips)
    const headerSkip = Math.min(56, Math.floor(minLen / 4));
    const shingleMap = new Map<number, number[]>();
    for (let i = headerSkip; i + 4 <= binA.length; i += 2) {
      const shingle =
        (binA.charCodeAt(i) << 24) |
        (binA.charCodeAt(i + 1) << 16) |
        (binA.charCodeAt(i + 2) << 8) |
        binA.charCodeAt(i + 3);
      let list = shingleMap.get(shingle);
      if (!list) {
        list = [];
        shingleMap.set(shingle, list);
      }
      if (list.length < 8) list.push(i);
    }

    const offsetCounts = new Map<number, number>();
    let bestHits = 0;
    let totalProbes = 0;
    for (let j = headerSkip; j + 4 <= binB.length; j += 2) {
      totalProbes++;
      const shingle =
        (binB.charCodeAt(j) << 24) |
        (binB.charCodeAt(j + 1) << 16) |
        (binB.charCodeAt(j + 2) << 8) |
        binB.charCodeAt(j + 3);
      const positions = shingleMap.get(shingle);
      if (!positions) continue;
      for (const i of positions) {
        const delta = i - j;
        const nextCount = (offsetCounts.get(delta) || 0) + 1;
        offsetCounts.set(delta, nextCount);
        if (nextCount > bestHits) bestHits = nextCount;
      }
    }

    if (totalProbes === 0) return 0;
    return Math.min(100, Math.round((bestHits / totalProbes) * 100));
  } catch {
    return 0;
  }
}
