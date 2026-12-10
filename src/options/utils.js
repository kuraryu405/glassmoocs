import { LOCKED_TAB_MODE, TAB_THEME_PRESETS } from './constants.js';

const MAX_BG_DIMENSION = 1920;
const MAX_DATA_URL_BYTES = 1.6 * 1024 * 1024;

export function validateBackgroundUrl(value, backgroundUrlError) {
  const normalized = value.trim();
  if (!normalized) return '';
  if (normalized.startsWith('data:image/')) return '';

  try {
    const { protocol } = new URL(normalized);
    if (protocol === 'http:' || protocol === 'https:') {
      return '';
    }
  } catch {
    return backgroundUrlError;
  }

  return backgroundUrlError;
}

export function formatByteSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function optimizeBackgroundImageFile(file) {
  return new Promise((resolve, reject) => {
    if (!(file instanceof Blob)) {
      reject(new Error('画像ファイルを選択してください。'));
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(objectUrl);
      try {
        const naturalWidth = image.naturalWidth || image.width;
        const naturalHeight = image.naturalHeight || image.height;
        if (!naturalWidth || !naturalHeight) {
          reject(new Error('画像のサイズを読み取れませんでした。'));
          return;
        }

        const scale = Math.min(
          1,
          MAX_BG_DIMENSION / Math.max(naturalWidth, naturalHeight),
        );
        const width = Math.max(1, Math.round(naturalWidth * scale));
        const height = Math.max(1, Math.round(naturalHeight * scale));

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('画像変換コンテキストを初期化できませんでした。'));
          return;
        }
        ctx.drawImage(image, 0, 0, width, height);

        const mimeTypes = ['image/webp', 'image/jpeg'];
        const qualities = [0.84, 0.72, 0.6];
        let dataUrl = '';

        for (const mime of mimeTypes) {
          for (const quality of qualities) {
            const candidate = canvas.toDataURL(mime, quality);
            if (
              candidate.startsWith(`data:${mime}`) &&
              candidate.length <= MAX_DATA_URL_BYTES
            ) {
              dataUrl = candidate;
              break;
            }
          }
          if (dataUrl) break;
        }

        if (!dataUrl) {
          dataUrl = canvas.toDataURL('image/jpeg', 0.55);
        }

        resolve({
          dataUrl,
          width,
          height,
          originalBytes: file.size || 0,
          optimizedBytes: Math.round((dataUrl.length * 3) / 4),
        });
      } catch (error) {
        reject(error);
      }
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('画像ファイルを読み込めませんでした。'));
    };
    image.src = objectUrl;
  });
}

export function normalizeSettingsForOptions(rawSettings) {
  return {
    ...rawSettings,
    tabColorMode: LOCKED_TAB_MODE,
  };
}

export function createSettingsSnapshot(rawSettings, rawBackgroundUrl) {
  return JSON.stringify({
    settings: normalizeSettingsForOptions(rawSettings),
    backgroundUrl:
      typeof rawBackgroundUrl === 'string' ? rawBackgroundUrl.trim() : '',
  });
}

export function getBackgroundPreviewHost(value) {
  if (!value) return '';
  if (value.startsWith('data:')) return '保存済みの背景画像データ';

  try {
    return new URL(value).host;
  } catch {
    return 'URL形式を確認してください';
  }
}

export function hexToRgb(hex) {
  if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) {
    return null;
  }

  return {
    r: Number.parseInt(hex.slice(1, 3), 16),
    g: Number.parseInt(hex.slice(3, 5), 16),
    b: Number.parseInt(hex.slice(5, 7), 16),
  };
}

export function toAlphaColor(hex, alpha) {
  const rgb = hexToRgb(hex);
  if (!rgb) return `rgba(15, 23, 42, ${alpha})`;

  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`;
}

export function getActiveThemeKey(tabColors) {
  const matchedPreset = TAB_THEME_PRESETS.find((preset) =>
    Object.entries(preset.colors).every(
      ([key, color]) => tabColors?.[key] === color,
    ),
  );
  return matchedPreset ? matchedPreset.key : '';
}
