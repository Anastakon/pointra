/* global FocusFlowCore */
(function (root) {
  'use strict';

  const ns = root.__FocusFlowModules = root.__FocusFlowModules || {};

  ns.createLocalAi = function createLocalAi(core) {
    const {
      isSameBaseLang,
      detectScriptLangHint,
      detectFallbackScriptLang,
      normalizeAvailabilityStatus,
      resolveLocalTargetLang,
      normalizeDownloadProgress,
      formatLocalTranslatorError,
      pickDetectedLanguage,
      splitTextForLocalTranslate,
      maskCodeTokens,
      unmaskCodeTokens
    } = core;

    const LOCAL_TRANSLATOR_MAX_CACHE = 6;
    const localTranslatorCache = new Map();
    const resolvedTargetCache = new Map();
    const resolvedTargetInFlight = new Map();
    const pairAvailabilityCache = new Map();
    const activeLocalDownloads = new Map();
    let detectorPromise = null;

    function destroyTranslatorInstance(promiseOrInstance) {
      if (!promiseOrInstance) return;
      if (typeof promiseOrInstance.then === 'function') {
        promiseOrInstance
          .then((inst) => {
            if (inst && typeof inst.destroy === 'function') {
              try { inst.destroy(); } catch (_e) {}
            }
          })
          .catch(() => {});
        return;
      }
      if (typeof promiseOrInstance.destroy === 'function') {
        try { promiseOrInstance.destroy(); } catch (_e) {}
      }
    }

    function setLocalTranslatorCache(pairKey, promise) {
      if (localTranslatorCache.has(pairKey)) {
        const prev = localTranslatorCache.get(pairKey);
        if (prev !== promise) {
          destroyTranslatorInstance(prev);
        }
        localTranslatorCache.delete(pairKey);
      }
      localTranslatorCache.set(pairKey, promise);
      while (localTranslatorCache.size > LOCAL_TRANSLATOR_MAX_CACHE) {
        const oldestKey = localTranslatorCache.keys().next().value;
        const evicted = localTranslatorCache.get(oldestKey);
        localTranslatorCache.delete(oldestKey);
        destroyTranslatorInstance(evicted);
      }
    }

    function clearLocalTranslatorCache() {
      for (const p of localTranslatorCache.values()) {
        destroyTranslatorInstance(p);
      }
      localTranslatorCache.clear();
      resolvedTargetCache.clear();
      resolvedTargetInFlight.clear();
      pairAvailabilityCache.clear();
      activeLocalDownloads.clear();
      if (detectorPromise) {
        destroyTranslatorInstance(detectorPromise);
        detectorPromise = null;
      }
    }

    window.addEventListener('pagehide', clearLocalTranslatorCache);

    function areScriptsCompatible(textA, textB) {
      const hintA = detectScriptLangHint(textA);
      const hintB = detectScriptLangHint(textB);
      if (hintA && hintB && hintA !== hintB) return false;
      const hasCjkA = /[\u4e00-\u9fff\u3400-\u4dbf]/.test(textA || '');
      const hasCjkB = /[\u4e00-\u9fff\u3400-\u4dbf]/.test(textB || '');
      const hasLatinA = /[A-Za-z]/.test(textA || '');
      const hasLatinB = /[A-Za-z]/.test(textB || '');
      if (hasCjkA && !hasLatinA && !hasCjkB && hasLatinB) return false;
      if (hasLatinA && !hasCjkA && hasCjkB && !hasLatinB) return false;
      return true;
    }

    async function detectSourceLang(text, hintText) {
      // Script-level detection first (ratio-guarded so single Kana/Hangul never hijacks EN/ZH)
      const scriptHint = detectScriptLangHint(text);
      if (scriptHint) return scriptHint;

      const useHint = Boolean(
        hintText &&
        typeof hintText === 'string' &&
        hintText.length > (text || '').length &&
        (text || '').length < 28 &&
        areScriptsCompatible(text, hintText)
      );
      const sample = useHint ? hintText : text;
      if (useHint) {
        const hintScript = detectScriptLangHint(hintText);
        if (hintScript) return hintScript;
      }

      if (typeof self !== 'undefined' && 'LanguageDetector' in self && self.LanguageDetector) {
        try {
          let canCreate = true;
          if (!detectorPromise && typeof self.LanguageDetector.availability === 'function') {
            const rawStatus = await self.LanguageDetector.availability();
            const normStatus = normalizeAvailabilityStatus(rawStatus);
            if (normStatus === 'unavailable') {
              canCreate = false;
            } else if (
              (normStatus === 'downloadable' || normStatus === 'downloading') &&
              typeof navigator !== 'undefined' &&
              navigator.userActivation &&
              !navigator.userActivation.isActive
            ) {
              canCreate = false;
            }
          }
          if (canCreate) {
            if (!detectorPromise) {
              detectorPromise = self.LanguageDetector.create();
            }
            const detector = await detectorPromise;
            const results = await detector.detect(sample);
            const picked = pickDetectedLanguage(results, sample);
            if (picked) return picked;
          }
        } catch (_err) {
          // Never poison detectorPromise permanently on transient NotAllowedError / service crash
          detectorPromise = null;
        }
      }

      return detectFallbackScriptLang(sample);
    }

    async function resolveLocalTargetLangCached(sourceLanguage, targetLang, opts) {
      const rawTarget = targetLang || 'zh-CN';
      const cacheKey = `${sourceLanguage}|${rawTarget}`;
      const isPrefetch = Boolean(opts && opts.isPrefetch);
      const cached = resolvedTargetCache.get(cacheKey);
      if (cached) {
        // Permanently reuse confirmed 'available' pairs; for non-available pairs ('downloadable'/'downloading'/'unavailable'),
        // keep suppressing prefetches without IPC spam, but always re-check on explicit focus calls so packs downloaded
        // via popup/other tabs or completed background downloads activate immediately on next hover.
        if (cached.status === 'available' || isPrefetch) {
          return cached;
        }
      }
      if (resolvedTargetInFlight.has(cacheKey)) {
        return resolvedTargetInFlight.get(cacheKey);
      }
      const p = resolveLocalTargetLang(
        typeof self !== 'undefined' ? self.Translator : null,
        sourceLanguage,
        rawTarget
      ).then((res) => {
        resolvedTargetInFlight.delete(cacheKey);
        const entry = {
          targetLanguage: res.targetLanguage,
          status: res.status,
          checkedAt: Date.now()
        };
        resolvedTargetCache.set(cacheKey, entry);
        pairAvailabilityCache.set(`${sourceLanguage}->${res.targetLanguage}`, res.status);
        return entry;
      }).catch((err) => {
        resolvedTargetInFlight.delete(cacheKey);
        throw err;
      });
      resolvedTargetInFlight.set(cacheKey, p);
      return p;
    }

    // Per-source-language prefetch guard: hovering one downloadable/unavailable ko/ru comment
    // never suppresses prefetches for en->zh or ja->zh paragraphs whose packs are available.
    function isLocalTextBlockedForPrefetch(text, targetLang) {
      const rawTarget = targetLang || 'zh-CN';
      const approxSrc = detectScriptLangHint(text) || detectFallbackScriptLang(text);
      if (!approxSrc) return false;
      const cacheKey = `${approxSrc}|${rawTarget}`;
      const info = resolvedTargetCache.get(cacheKey);
      if (!info || info.status === 'available') {
        return false;
      }
      const pairKey = `${approxSrc}->${info.targetLanguage}`;
      return !localTranslatorCache.has(pairKey);
    }

    function withTimeout(promise, ms, timeoutMessage) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const err = new Error(timeoutMessage || '端侧翻译请求超时，请重试。');
          err.isTimeout = true;
          reject(err);
        }, ms);
        promise.then(
          (val) => {
            clearTimeout(timer);
            resolve(val);
          },
          (err) => {
            clearTimeout(timer);
            reject(err);
          }
        );
      });
    }

    function classifyNotAllowedError(err, sourceLanguage, targetLanguage) {
      const rawMsg = err && err.message ? String(err.message) : '';
      const isPolicyError = /permissions policy|feature policy|cross-origin|not allowed in this document/i.test(rawMsg) ||
        (window !== window.top && typeof navigator !== 'undefined' && navigator.userActivation && navigator.userActivation.isActive);
      if (isPolicyError) {
        const policyErr = new Error(formatLocalTranslatorError(err, sourceLanguage, targetLanguage, navigator.userAgent));
        policyErr.isPolicyBlocked = true;
        return policyErr;
      }
      const gestureErr = new Error(`端侧离线语言包 (${sourceLanguage} → ${targetLanguage}) 需要点击授权下载。`);
      gestureErr.needsUserGesture = true;
      gestureErr.sourceLanguage = sourceLanguage;
      gestureErr.targetLanguage = targetLanguage;
      return gestureErr;
    }

    function getOrCreateLocalTranslator(sourceLanguage, targetLanguage, knownStatus, opts) {
      const pairKey = `${sourceLanguage}->${targetLanguage}`;
      const existing = localTranslatorCache.get(pairKey);
      if (existing) {
        // Touch LRU order
        localTranslatorCache.delete(pairKey);
        localTranslatorCache.set(pairKey, existing);
        return { promise: existing, reused: true, pairKey };
      }

      // Store single shared in-flight promise SYNCHRONOUSLY before any await to eliminate TOCTOU races
      const initPromise = (async () => {
        let status = knownStatus;
        if (!status && typeof self.Translator.availability === 'function') {
          const raw = await self.Translator.availability({ sourceLanguage, targetLanguage });
          status = normalizeAvailabilityStatus(raw);
        }
        if (!status) status = 'available';
        pairAvailabilityCache.set(pairKey, status);

        if (status === 'unavailable') {
          const err = new Error(`当前浏览器端侧暂不支持 ${sourceLanguage} → ${targetLanguage} 语言包，请切换其他引擎。`);
          err.isUnavailable = true;
          throw err;
        }

        if (status === 'downloadable' || status === 'downloading') {
          if (opts && opts.isPrefetch) {
            const skipErr = new Error('PREFETCH_NEEDS_DOWNLOAD');
            skipErr.isPrefetchSkipped = true;
            throw skipErr;
          }
          const hasActivation = typeof navigator === 'undefined' || !navigator.userActivation || navigator.userActivation.isActive;
          if (!hasActivation) {
            const err = new Error(
              status === 'downloading'
                ? `端侧离线语言包 (${sourceLanguage} → ${targetLanguage}) 正在下载中，请点击授权查看进度。`
                : `端侧离线语言包 (${sourceLanguage} → ${targetLanguage}) 需要点击授权下载。`
            );
            err.needsUserGesture = true;
            err.availabilityStatus = status;
            err.sourceLanguage = sourceLanguage;
            err.targetLanguage = targetLanguage;
            throw err;
          }
        }

        const createOpts = { sourceLanguage, targetLanguage };
        if (opts && typeof opts.onDownloadProgress === 'function') {
          createOpts.monitor = (m) => {
            m.addEventListener('downloadprogress', (e) => {
              opts.onDownloadProgress(normalizeDownloadProgress(e), e);
            });
          };
        }
        const timeoutMs = (status === 'downloadable' || status === 'downloading') ? 120000 : 25000;
        const instance = await withTimeout(
          self.Translator.create(createOpts),
          timeoutMs,
          `端侧模型初始化超时 (${sourceLanguage} → ${targetLanguage})，请检查网络或重试。`
        );
        pairAvailabilityCache.set(pairKey, 'available');
        initPromise._ftReady = true;
        return instance;
      })().catch((err) => {
        if (localTranslatorCache.get(pairKey) === initPromise) {
          localTranslatorCache.delete(pairKey);
        }
        throw err;
      });

      setLocalTranslatorCache(pairKey, initPromise);
      return { promise: initPromise, reused: false, pairKey };
    }

    // Called synchronously inside click handlers (zero preceding awaits) to preserve user activation
    function startAuthorizedDownload({ sourceLanguage, targetLanguage, onProgress }) {
      const pairKey = `${sourceLanguage}->${targetLanguage}`;
      let downloadPromise = activeLocalDownloads.get(pairKey);
      if (!downloadPromise) {
        downloadPromise = self.Translator.create({
          sourceLanguage,
          targetLanguage,
          monitor(m) {
            m.addEventListener('downloadprogress', (e) => {
              if (typeof onProgress === 'function') {
                onProgress(normalizeDownloadProgress(e), e);
              }
            });
          }
        });
        activeLocalDownloads.set(pairKey, downloadPromise);
        setLocalTranslatorCache(pairKey, downloadPromise);
      }

      return downloadPromise.then((inst) => {
        if (activeLocalDownloads.get(pairKey) === downloadPromise) {
          activeLocalDownloads.delete(pairKey);
        }
        pairAvailabilityCache.set(pairKey, 'available');
        for (const [k, v] of resolvedTargetCache.entries()) {
          if (k.startsWith(`${sourceLanguage}|`) && v && v.targetLanguage === targetLanguage) {
            resolvedTargetCache.set(k, { targetLanguage, status: 'available', checkedAt: Date.now() });
          }
        }
        return inst;
      }).catch((err) => {
        if (activeLocalDownloads.get(pairKey) === downloadPromise) {
          activeLocalDownloads.delete(pairKey);
        }
        if (localTranslatorCache.get(pairKey) === downloadPromise) {
          localTranslatorCache.delete(pairKey);
        }
        throw err;
      });
    }

    async function translateChromeLocal(text, targetLang, opts) {
      if (typeof self === 'undefined' || !('Translator' in self)) {
        throw new Error('当前浏览器不支持端侧本地 Translator API（需 Chrome 138+ / Edge 148+），请在弹窗切换到其他引擎。');
      }
      const options = opts || {};
      const sourceLanguage = await detectSourceLang(text, options.hintText);
      const rawTarget = targetLang || 'zh-CN';
      if (isSameBaseLang(sourceLanguage, rawTarget)) {
        const sameErr = new Error('SAME_LANGUAGE');
        sameErr.isSameLanguage = true;
        throw sameErr;
      }

      const resolved = await resolveLocalTargetLangCached(sourceLanguage, rawTarget, {
        isPrefetch: Boolean(options.isPrefetch)
      });
      const targetLanguage = resolved.targetLanguage;
      const knownStatus = resolved.status;

      if (options.isPrefetch && knownStatus !== 'available' && !localTranslatorCache.has(`${sourceLanguage}->${targetLanguage}`)) {
        const skipErr = new Error('PREFETCH_NEEDS_DOWNLOAD');
        skipErr.isPrefetchSkipped = true;
        throw skipErr;
      }

      const { promise: translatorPromise, reused, pairKey } = getOrCreateLocalTranslator(
        sourceLanguage,
        targetLanguage,
        knownStatus,
        options
      );

      const { maskedText, entries: codeEntries } = maskCodeTokens(text, options.codeTokens);
      const chunks = splitTextForLocalTranslate(maskedText, 1200);

      try {
        const translator = await translatorPromise;
        const translatedChunks = [];
        for (let i = 0; i < chunks.length; i++) {
          const outChunk = await withTimeout(
            translator.translate(chunks[i]),
            20000,
            `端侧本地翻译超时 (${sourceLanguage} → ${targetLanguage})，请重试。`
          );
          translatedChunks.push(String(outChunk || '').trim());
        }
        const joined = translatedChunks.join(' ').trim();
        return unmaskCodeTokens(joined, codeEntries);
      } catch (err) {
        if (err && (err.isPrefetchSkipped || err.needsUserGesture || err.isUnavailable || err.isPolicyBlocked)) {
          throw err;
        }

        const cachedNow = localTranslatorCache.get(pairKey);
        if (cachedNow === translatorPromise) {
          localTranslatorCache.delete(pairKey);
          destroyTranslatorInstance(translatorPromise);
        }

        if (err && err.name === 'NotAllowedError') {
          throw classifyNotAllowedError(err, sourceLanguage, targetLanguage);
        }

        // Transparent single retry when a reused session was evicted/crashed by Chromium
        if (reused && !options._retried && !(err && err.name === 'AbortError')) {
          resolvedTargetCache.delete(`${sourceLanguage}|${rawTarget}`);
          return translateChromeLocal(text, targetLang, Object.assign({}, options, { _retried: true }));
        }

        throw new Error(formatLocalTranslatorError(err, sourceLanguage, targetLanguage, navigator.userAgent));
      }
    }

    async function trySilentLocalDraft(text, targetLang) {
      if (typeof self === 'undefined' || !('Translator' in self) || typeof self.Translator.availability !== 'function') {
        return null;
      }
      let pairKey = '';
      let usedPromise = null;
      try {
        const sourceLanguage = await detectSourceLang(text);
        const rawTarget = targetLang || 'zh-CN';
        if (isSameBaseLang(sourceLanguage, rawTarget)) {
          return null;
        }
        const resolved = await resolveLocalTargetLangCached(sourceLanguage, rawTarget, { isPrefetch: false });
        if (resolved.status !== 'available') {
          return null;
        }
        const targetLanguage = resolved.targetLanguage;
        const entry = getOrCreateLocalTranslator(sourceLanguage, targetLanguage, 'available', { isPrefetch: true });
        pairKey = entry.pairKey;
        usedPromise = entry.promise;
        const translator = await usedPromise;
        const chunks = splitTextForLocalTranslate(text, 1200);
        const parts = [];
        for (let i = 0; i < chunks.length; i++) {
          parts.push(String(await withTimeout(translator.translate(chunks[i]), 10000, 'draft timeout') || '').trim());
        }
        return parts.join(' ').trim() || null;
      } catch (_err) {
        if (pairKey && usedPromise && localTranslatorCache.get(pairKey) === usedPromise) {
          localTranslatorCache.delete(pairKey);
          destroyTranslatorInstance(usedPromise);
        }
        return null;
      }
    }

    return {
      detectSourceLang,
      resolveLocalTargetLangCached,
      isLocalTextBlockedForPrefetch,
      startAuthorizedDownload,
      translateChromeLocal,
      trySilentLocalDraft,
      clearLocalTranslatorCache
    };
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
