(function () {
  if (globalThis.__glassmoocsBackgroundBooted) {
    return;
  }
  globalThis.__glassmoocsBackgroundBooted = true;

  const BACKGROUND_STORAGE_KEY = 'glassmoocs_background_image';
  const LEGACY_BACKGROUND_STORAGE_KEY = 'iniad_bg_image';
  const BACKGROUND_CACHE_META_KEY = 'glassmoocs_bg_cache_meta_v1';
  const LAYER_SELECTOR = '[data-glassmoocs-bg-layer="true"]';
  const MAX_BG_DIMENSION = 1920;
  const MAX_DATA_URL_BYTES = 1.6 * 1024 * 1024;

  let currentUrl = '';
  let activeLoadToken = 0;
  let pendingBodyMount = false;

  function getExtensionStorage() {
    if (globalThis.browser?.storage?.local) {
      return {
        area: globalThis.browser.storage.local,
        areaName: 'local',
        promiseBased: true,
      };
    }

    if (globalThis.chrome?.storage?.local) {
      return {
        area: chrome.storage.local,
        areaName: 'local',
        promiseBased: false,
      };
    }

    if (globalThis.chrome?.storage?.sync) {
      return {
        area: chrome.storage.sync,
        areaName: 'sync',
        promiseBased: false,
      };
    }

    return null;
  }

  function storageGet(storage, keys, callback, fallback) {
    if (storage.promiseBased) {
      storage.area.get(keys).then(callback).catch(fallback);
      return;
    }

    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      callback(value);
    };
    const runFallback = () => {
      if (settled) return;
      settled = true;
      fallback();
    };

    try {
      storage.area.get(keys, (result) => {
        if (globalThis.chrome?.runtime?.lastError) {
          runFallback();
          return;
        }
        finish(result);
      });
    } catch {
      runFallback();
    }
  }

  function storageSet(storage, values) {
    return new Promise((resolve, reject) => {
      try {
        if (storage.promiseBased) {
          storage.area.set(values).then(resolve, reject);
          return;
        }
        storage.area.set(values, () => {
          const error = globalThis.chrome?.runtime?.lastError;
          if (error) {
            reject(new Error(error.message));
            return;
          }
          resolve();
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  function readCachedMeta() {
    try {
      const raw = localStorage.getItem(BACKGROUND_CACHE_META_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return {
            hasCustom: Boolean(parsed.hasCustom),
            url: typeof parsed.url === 'string' ? parsed.url.trim() : '',
          };
        }
      }
    } catch {
      // Ignore storage access failures.
    }

    try {
      const legacy = (
        localStorage.getItem(LEGACY_BACKGROUND_STORAGE_KEY) || ''
      ).trim();
      if (legacy) {
        return {
          hasCustom: true,
          url: legacy.startsWith('data:') ? '' : legacy,
        };
      }
    } catch {
      // Ignore storage access failures.
    }

    return { hasCustom: false, url: '' };
  }

  function writeCachedMeta(url) {
    const normalized = typeof url === 'string' ? url.trim() : '';
    try {
      // 未移行状態と「明示的に背景なし」を区別するため、空でもメタを書き残す。
      // data: URL は storage.local 側にのみ保持し、MOOCs オリジンの
      // localStorage 枠を圧迫しない。
      const meta = normalized
        ? {
            hasCustom: true,
            url: normalized.startsWith('data:') ? '' : normalized,
          }
        : {
            hasCustom: false,
            url: '',
          };
      localStorage.setItem(BACKGROUND_CACHE_META_KEY, JSON.stringify(meta));
    } catch {
      // Ignore quota or privacy errors.
    }
  }

  function ensureLayerElement() {
    if (!document.body) {
      return null;
    }

    let layer = document.querySelector(LAYER_SELECTOR);
    if (!layer) {
      layer = document.createElement('div');
      layer.className = 'glassmoocs-bg-layer';
      layer.dataset.glassmoocsBgLayer = 'true';
      layer.setAttribute('aria-hidden', 'true');

      const img = document.createElement('img');
      img.className = 'glassmoocs-bg-image';
      img.alt = '';
      img.decoding = 'async';
      img.draggable = false;
      if ('fetchPriority' in img) {
        img.fetchPriority = 'high';
      }

      layer.appendChild(img);
      document.body.prepend(layer);
    }

    return layer;
  }

  function removeLayerElement() {
    const layer = document.querySelector(LAYER_SELECTOR);
    if (layer) {
      layer.remove();
    }
  }

  function setBackgroundState(state) {
    document.documentElement.dataset.glassmoocsBgState = state;
  }

  function mountImageIntoLayer(url, loadToken) {
    const layer = ensureLayerElement();
    if (!layer) {
      scheduleBodyMount();
      return;
    }

    const img = layer.querySelector('img.glassmoocs-bg-image');
    if (!(img instanceof HTMLImageElement)) {
      return;
    }

    if (img.dataset.glassmoocsSrc === url && img.complete && img.naturalWidth) {
      setBackgroundState('ready');
      return;
    }

    setBackgroundState('loading');
    img.dataset.glassmoocsSrc = url;

    const markReady = () => {
      if (loadToken !== activeLoadToken) return;
      if (typeof img.decode === 'function') {
        img
          .decode()
          .catch(() => {})
          .finally(() => {
            if (loadToken !== activeLoadToken) return;
            setBackgroundState('ready');
          });
        return;
      }
      setBackgroundState('ready');
    };

    const markError = () => {
      if (loadToken !== activeLoadToken) return;
      setBackgroundState('error');
    };

    img.onload = markReady;
    img.onerror = markError;
    img.src = url;

    if (img.complete && img.naturalWidth > 0) {
      markReady();
    }
  }

  function scheduleBodyMount() {
    if (pendingBodyMount) return;
    pendingBodyMount = true;

    let settled = false;
    let observer = null;

    const cleanup = () => {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      document.removeEventListener('DOMContentLoaded', onReady);
    };

    const onReady = () => {
      if (settled) return;
      settled = true;
      pendingBodyMount = false;
      cleanup();
      if (currentUrl) {
        mountImageIntoLayer(currentUrl, activeLoadToken);
      }
    };

    if (document.body) {
      onReady();
      return;
    }

    observer = new MutationObserver(() => {
      if (!document.body) return;
      onReady();
    });
    observer.observe(document.documentElement, { childList: true });
    document.addEventListener('DOMContentLoaded', onReady, { once: true });
  }

  function applyBackgroundImage(rawUrl) {
    const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
    const root = document.documentElement;
    writeCachedMeta(url);

    if (!url) {
      activeLoadToken += 1;
      currentUrl = '';
      root.dataset.glassmoocsBackground = 'none';
      setBackgroundState('idle');
      if (document.body) {
        document.body.style.removeProperty('background-image');
        document.body.style.removeProperty('background-size');
        document.body.style.removeProperty('background-attachment');
        document.body.style.removeProperty('background-position');
        document.body.style.removeProperty('background-repeat');
      }
      removeLayerElement();
      return;
    }

    root.dataset.glassmoocsBackground = 'custom';
    if (document.body) {
      // 旧インライン style が残っていた場合は除去して固定レイヤーに一本化する。
      document.body.style.removeProperty('background-image');
      document.body.style.removeProperty('background-attachment');
    }

    const bgState = root.dataset.glassmoocsBgState;
    if (currentUrl === url && (bgState === 'ready' || bgState === 'loading')) {
      if (!document.body) {
        scheduleBodyMount();
        return;
      }

      const existingLayer = document.querySelector(LAYER_SELECTOR);
      const existingImg = existingLayer?.querySelector(
        'img.glassmoocs-bg-image',
      );
      if (
        existingImg instanceof HTMLImageElement &&
        existingImg.dataset.glassmoocsSrc === url
      ) {
        return;
      }
    }

    currentUrl = url;
    activeLoadToken += 1;
    const token = activeLoadToken;

    if (document.body) {
      mountImageIntoLayer(url, token);
    } else {
      setBackgroundState('loading');
      scheduleBodyMount();
    }
  }

  function readBackgroundImage(callback) {
    const extensionStorage = getExtensionStorage();

    if (extensionStorage) {
      storageGet(
        extensionStorage,
        [BACKGROUND_STORAGE_KEY],
        (result) => {
          const stored = result?.[BACKGROUND_STORAGE_KEY];
          // 空文字 '' も「明示的に背景なし」として確定扱いし、
          // 拡張ストレージ側で確定済みのときだけ旧 localStorage キーを掃除する。
          if (typeof stored === 'string') {
            try {
              localStorage.removeItem(LEGACY_BACKGROUND_STORAGE_KEY);
            } catch {
              // Ignore page localStorage errors.
            }
            callback(stored.trim());
            return;
          }

          let legacyImage = '';
          try {
            legacyImage =
              localStorage.getItem(LEGACY_BACKGROUND_STORAGE_KEY) || '';
          } catch {
            legacyImage = '';
          }
          const normalizedLegacy = legacyImage.trim();
          callback(normalizedLegacy);

          // 未移行の旧背景が存在する場合は拡張ストレージへ移行し、
          // 書き込み成功後にのみ旧 localStorage キーを削除する。
          if (normalizedLegacy) {
            storageSet(extensionStorage, {
              [BACKGROUND_STORAGE_KEY]: normalizedLegacy,
            })
              .then(() => {
                try {
                  localStorage.removeItem(LEGACY_BACKGROUND_STORAGE_KEY);
                } catch {
                  // Ignore page localStorage errors.
                }
              })
              .catch(() => {});
          }
        },
        () => {
          let legacyImage = '';
          try {
            legacyImage =
              localStorage.getItem(LEGACY_BACKGROUND_STORAGE_KEY) || '';
          } catch {
            legacyImage = '';
          }
          callback(legacyImage.trim());
        },
      );
      return;
    }

    let legacyImage = '';
    try {
      legacyImage = localStorage.getItem(LEGACY_BACKGROUND_STORAGE_KEY) || '';
    } catch {
      legacyImage = '';
    }
    callback(legacyImage.trim());
  }

  async function saveBackgroundImage(rawUrl) {
    const normalized = typeof rawUrl === 'string' ? rawUrl.trim() : '';
    const extensionStorage = getExtensionStorage();

    if (extensionStorage) {
      // クリア時は remove ではなく空文字 '' を保存し、旧キーへのフォールバックを防ぐ。
      await storageSet(extensionStorage, {
        [BACKGROUND_STORAGE_KEY]: normalized,
      });
      try {
        localStorage.removeItem(LEGACY_BACKGROUND_STORAGE_KEY);
      } catch {
        // Ignore page localStorage errors.
      }
    } else if (normalized) {
      try {
        localStorage.setItem(LEGACY_BACKGROUND_STORAGE_KEY, normalized);
      } catch {
        throw new Error(
          '背景画像を保存できませんでした。画像サイズまたはブラウザの保存容量を確認してください。',
        );
      }
    } else {
      try {
        localStorage.removeItem(LEGACY_BACKGROUND_STORAGE_KEY);
      } catch {
        throw new Error('背景画像の削除に失敗しました。');
      }
    }

    applyBackgroundImage(normalized);
    return normalized;
  }

  function optimizeBackgroundFile(file) {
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

  function refreshBackgroundImage() {
    readBackgroundImage((savedImage) => {
      applyBackgroundImage(savedImage);
    });
  }

  // 初回描画前にキャッシュメタから同期的にテーマ属性を確定させ、
  // ライト→ダークの白フラッシュと白背景×白文字の崩壊を防ぐ。
  const cachedMeta = readCachedMeta();
  if (cachedMeta.hasCustom) {
    document.documentElement.dataset.glassmoocsBackground = 'custom';
    setBackgroundState('loading');
    if (cachedMeta.url) {
      currentUrl = cachedMeta.url;
      activeLoadToken += 1;
      if (document.body) {
        mountImageIntoLayer(cachedMeta.url, activeLoadToken);
      } else {
        scheduleBodyMount();
      }
    }
  }

  refreshBackgroundImage();

  globalThis.__glassmoocsBackgroundController = {
    applyBackgroundImage,
    refreshBackgroundImage,
    saveBackgroundImage,
    optimizeBackgroundFile,
    getCurrentBackgroundUrl() {
      return currentUrl;
    },
  };
})();
