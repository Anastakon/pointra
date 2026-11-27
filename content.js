/* global chrome, FocusFlowCore */
(function () {
  'use strict';

  if (window.__FOCUSFLOW_LOADED__) return;
  window.__FOCUSFLOW_LOADED__ = true;

  const mods = (typeof globalThis !== 'undefined' ? globalThis : window).__FocusFlowModules;
  if (typeof FocusFlowCore === 'undefined' || !mods || !mods.createLocalAi || !mods.createDom || !mods.createUi) {
    return;
  }

  const {
    DEFAULT_SETTINGS,
    LookaheadScheduler,
    shouldSkipText,
    shouldSkipSelection,
    isDomainDisabled
  } = FocusFlowCore;

  let settings = Object.assign({}, DEFAULT_SETTINGS);
  let settingsLoaded = !hasChromeStorage();
  const startedInExtensionContext = Boolean(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
  let topFrameHostname = '';
  let topHostResolved = window === window.top || !(typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function');
  let port = null;
  let reqSeq = 0;
  const pendingRequests = new Map();
  const pendingCacheGets = new Map();

  let hoverTimer = null;
  let headstartTimer = null;
  let prefetchTimer = null;
  let scrollSettleTimer = null;
  let currentHoverEl = null;
  let lastReadIdx = -1;
  const lastLookaheadEls = new Set();
  let warmedApiUrl = '';
  let lastMoveX = -1;
  let lastMoveY = -1;
  let lastMoveTime = 0;
  let lastMoveSpeed = 0;
  let lastPointerEvent = { altKey: false, shiftKey: false, ctrlKey: false, metaKey: false };
  let lastHref = window.location.href;
  let layoutShiftGuardUntil = 0;

  if (window !== window.top) {
    try {
      if (window.top && window.top.location && window.top.location.hostname) {
        topFrameHostname = String(window.top.location.hostname).toLowerCase();
      }
    } catch (_err) {}
    if (!topFrameHostname && document.referrer) {
      try {
        const refUrl = new URL(document.referrer);
        if (refUrl.protocol === 'http:' || refUrl.protocol === 'https:') {
          topFrameHostname = refUrl.hostname.toLowerCase();
        }
      } catch (_err) {}
    }
  }

  function isExtensionContextAlive() {
    if (!startedInExtensionContext) return true;
    return Boolean(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
  }

  function isActiveOnPage() {
    if (!isExtensionContextAlive()) return false;
    if (!settingsLoaded || !topHostResolved) return false;
    if (!settings.enabled) return false;
    if (isDomainDisabled(window.location.hostname, settings.disabledDomains)) return false;
    if (topFrameHostname && isDomainDisabled(topFrameHostname, settings.disabledDomains)) return false;
    return true;
  }

  function hasChromeRuntime() {
    return typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.connect === 'function';
  }

  function hasChromeStorage() {
    return typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
  }

  function ensurePort() {
    if (!hasChromeRuntime()) return null;
    if (port) return port;

    try {
      port = chrome.runtime.connect({ name: 'focusflow-stream' });
    } catch (_err) {
      port = null;
      return null;
    }

    port.onMessage.addListener((msg) => {
      if (!msg || !msg.requestId) return;
      if (msg.type === 'CACHE_RESULT') {
        const resolver = pendingCacheGets.get(msg.requestId);
        if (resolver) {
          pendingCacheGets.delete(msg.requestId);
          resolver(typeof msg.text === 'string' && msg.text.length > 0 ? msg.text : null);
        }
        return;
      }

      const entry = pendingRequests.get(msg.requestId);
      if (!entry) return;

      if (msg.type === 'DELTA') {
        if (typeof entry.onDelta === 'function') {
          entry.onDelta(msg.delta || '');
        }
        return;
      }

      if (msg.type === 'DONE') {
        pendingRequests.delete(msg.requestId);
        if (typeof entry.onComplete === 'function') {
          entry.onComplete(msg.fullText || '', msg.usage || null, {
            globalCacheHit: Boolean(msg.globalCacheHit)
          });
        }
        return;
      }

      if (msg.type === 'ERROR') {
        pendingRequests.delete(msg.requestId);
        if (typeof entry.onError === 'function') {
          entry.onError(new Error(msg.error || '翻译失败'));
        }
      }
    });

    port.onDisconnect.addListener(() => {
      port = null;
      for (const resolve of pendingCacheGets.values()) {
        try { resolve(null); } catch (_e) {}
      }
      pendingCacheGets.clear();
      for (const entry of pendingRequests.values()) {
        if (typeof entry.onError === 'function') {
          entry.onError(new Error('扩展后台连接已断开，请重试。'));
        }
      }
      pendingRequests.clear();
    });

    return port;
  }

  function queryGlobalCache(cacheKey) {
    if (!cacheKey) return Promise.resolve(null);
    const activePort = ensurePort();
    if (activePort) {
      return new Promise((resolve) => {
        const requestId = `ft_cg_${Date.now()}_${++reqSeq}`;
        let done = false;
        const finish = (val) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          pendingCacheGets.delete(requestId);
          resolve(val || null);
        };
        const timer = setTimeout(() => finish(null), 400);
        pendingCacheGets.set(requestId, finish);
        try {
          activePort.postMessage({ type: 'CACHE_GET', requestId, cacheKey });
        } catch (_err) {
          finish(null);
        }
      });
    }
    if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
      return new Promise((resolve) => {
        try {
          chrome.runtime.sendMessage({ type: 'CACHE_GET', cacheKey }, (res) => {
            if (chrome.runtime && chrome.runtime.lastError) {
              resolve(null);
              return;
            }
            resolve(res && res.ok && typeof res.text === 'string' && res.text.length > 0 ? res.text : null);
          });
        } catch (_err) {
          resolve(null);
        }
      });
    }
    return Promise.resolve(null);
  }

  function writeGlobalCache(cacheKey, text) {
    if (!cacheKey || !text) return;
    const activePort = ensurePort();
    if (activePort) {
      try {
        activePort.postMessage({ type: 'CACHE_SET', cacheKey, text });
        return;
      } catch (_err) {}
    }
    if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
      try {
        const res = chrome.runtime.sendMessage({ type: 'CACHE_SET', cacheKey, text });
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch (_err) {}
    }
  }

  function warmupConnectionOnce() {
    if (!settings.enabled || settings.provider !== 'openai_compat') return;
    const url = (settings.apiUrl || '').trim();
    if (!url || warmedApiUrl === url) return;
    const activePort = ensurePort();
    if (!activePort) return;
    warmedApiUrl = url;
    try {
      activePort.postMessage({ type: 'WARMUP', apiUrl: url });
    } catch (_err) {
      warmedApiUrl = '';
    }
  }

  const localAi = mods.createLocalAi(FocusFlowCore);
  const dom = mods.createDom(FocusFlowCore, {
    getSettings: () => settings,
    onUrlCheck: () => checkSpaUrlChange()
  });

  function transport(req, callbacks) {
    const activeSettings = req.settings || settings;

    if (activeSettings.provider === 'chrome_local') {
      let cancelled = false;
      (async () => {
        if (req.key && !req.force) {
          const hit = await queryGlobalCache(req.key);
          if (cancelled) return;
          if (hit) {
            if (typeof callbacks.onComplete === 'function') {
              callbacks.onComplete(hit, null, { globalCacheHit: true });
            }
            return;
          }
        }

        const res = await localAi.translateChromeLocal(req.text, activeSettings.targetLang, {
          isPrefetch: Boolean(req.isPrefetch),
          codeTokens: req.codeTokens || null
        });
        if (cancelled) return;
        if (req.key && res) {
          writeGlobalCache(req.key, res);
        }
        if (typeof callbacks.onComplete === 'function') {
          callbacks.onComplete(res, null, { globalCacheHit: false });
        }
      })().catch((err) => {
        if (cancelled) return;
        if (typeof callbacks.onError === 'function') {
          callbacks.onError(err);
        }
      });
      return () => {
        cancelled = true;
      };
    }

    const activePort = ensurePort();
    if (!activePort) {
      if (typeof callbacks.onError === 'function') {
        callbacks.onError(new Error('无法连接扩展后台，请确保已通过 Chrome/Edge 扩展加载。'));
      }
      return () => {};
    }

    const requestId = `ft_${Date.now()}_${++reqSeq}`;
    pendingRequests.set(requestId, {
      onDelta: callbacks.onDelta,
      onComplete: callbacks.onComplete,
      onError: callbacks.onError
    });

    try {
      activePort.postMessage({
        type: 'TRANSLATE',
        requestId,
        cacheKey: req.key || '',
        force: Boolean(req.force),
        text: req.text,
        prevContext: req.prevContext || '',
        settings: activeSettings
      });
    } catch (err) {
      pendingRequests.delete(requestId);
      if (typeof callbacks.onError === 'function') {
        callbacks.onError(err);
      }
      return () => {};
    }

    return () => {
      if (!pendingRequests.has(requestId)) return;
      pendingRequests.delete(requestId);
      if (port) {
        try {
          port.postMessage({ type: 'ABORT', requestId });
        } catch (_err) {}
      }
    };
  }

  function requestBackgroundSelection({ text, prevContext, onDelta, onComplete, onError }) {
    const activePort = ensurePort();
    if (!activePort) {
      onError(new Error('无法连接扩展后台，请刷新页面重试。'));
      return () => {};
    }

    const requestId = `ft_sel_${Date.now()}_${++reqSeq}`;
    let buffer = '';
    pendingRequests.set(requestId, {
      onDelta: (d) => {
        buffer += d;
        onDelta(d, buffer);
      },
      onComplete: (full) => {
        onComplete(full || buffer);
      },
      onError
    });

    try {
      activePort.postMessage({
        type: 'TRANSLATE',
        mode: 'selection',
        requestId,
        text,
        prevContext,
        settings
      });
    } catch (err) {
      pendingRequests.delete(requestId);
      onError(err);
      return () => {};
    }

    return () => {
      if (!pendingRequests.has(requestId)) return;
      pendingRequests.delete(requestId);
      if (port) {
        try { port.postMessage({ type: 'ABORT', requestId }); } catch (_e) {}
      }
    };
  }

  function createSessionCacheAdapter(maxEntries) {
    const STORAGE_KEY = 'focusflow_cache_v1';
    const cap = maxEntries || 200;
    let memMap = null;

    function ensureLoaded() {
      if (memMap !== null) return memMap;
      try {
        const raw = window.sessionStorage.getItem(STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : {};
        memMap = parsed && typeof parsed === 'object' ? parsed : {};
      } catch (_err) {
        memMap = {};
      }
      return memMap;
    }

    function persist() {
      if (!memMap) return;
      try {
        const keys = Object.keys(memMap);
        if (keys.length > cap) {
          const dropCount = keys.length - cap;
          for (let i = 0; i < dropCount; i++) {
            delete memMap[keys[i]];
          }
        }
        window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(memMap));
      } catch (_err) {}
    }

    return {
      get(key) {
        const map = ensureLoaded();
        return map[key] || null;
      },
      set(key, value) {
        const map = ensureLoaded();
        delete map[key];
        map[key] = value;
        persist();
      },
      remove(key) {
        const map = ensureLoaded();
        if (key in map) {
          delete map[key];
          persist();
        }
      },
      clear() {
        memMap = {};
        try {
          window.sessionStorage.removeItem(STORAGE_KEY);
        } catch (_err) {}
      }
    };
  }

  const scheduler = new LookaheadScheduler({
    transport,
    getSettings: () => settings,
    storage: createSessionCacheAdapter(200),
    onInvalidate: (key) => {
      const activePort = ensurePort();
      if (!activePort || !key) return;
      try {
        activePort.postMessage({ type: 'CACHE_DELETE', cacheKey: key });
      } catch (_err) {}
    }
  });

  function clearPrefetchTimer() {
    if (prefetchTimer) {
      clearTimeout(prefetchTimer);
      prefetchTimer = null;
    }
  }

  function clearHeadstartTimer() {
    if (headstartTimer) {
      clearTimeout(headstartTimer);
      headstartTimer = null;
    }
  }

  function persistPartialSettings(partial) {
    settings = Object.assign({}, settings, partial);
    if (hasChromeStorage()) {
      try {
        chrome.storage.local.set(partial);
      } catch (_err) {}
    }
    ui.updateHud();
  }

  const ui = mods.createUi(FocusFlowCore, {
    dom,
    localAi,
    getSettings: () => settings,
    isActiveOnPage,
    scheduler,
    onTriggerFocus: (el, opts) => triggerFocusTranslation(el, opts),
    onSetEnabled: (nextEnabled) => setEnabled(nextEnabled),
    onUpdateSettings: (partial) => persistPartialSettings(partial),
    onClearTimersForClose: () => {
      if (hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
      clearPrefetchTimer();
    },
    queryGlobalCache,
    writeGlobalCache,
    requestBackgroundSelection
  });

  function isTriggerSatisfied(ev) {
    const mode = settings.triggerMode || 'hover';
    if (mode === 'hover') return true;
    if (mode === 'alt_hover') return Boolean(ev.altKey);
    if (mode === 'shift_hover') return Boolean(ev.shiftKey);
    if (mode === 'ctrl_hover') return Boolean(ev.ctrlKey || ev.metaKey);
    return true;
  }

  function isNextInReadingFlow(el) {
    if (!el) return false;
    if (lastLookaheadEls.has(el)) return true;
    const cached = dom.getCachedParagraphs();
    if (lastReadIdx >= 0 && cached.length > 0) {
      const idx = cached.indexOf(el);
      if (idx === lastReadIdx + 1 || idx === lastReadIdx + 2) return true;
    }
    return false;
  }

  function triggerFocusTranslation(el, options) {
    if (!isActiveOnPage() || !el || !el.isConnected) return;
    const force = Boolean(options && options.force);
    const pageLang = dom.getPageLangHint();

    const text = dom.extractCleanText(el);
    if (shouldSkipText(text, settings.targetLang, { pageLang })) return;

    const isPopover = dom.shouldUsePopoverFor(el);
    if (!isPopover) {
      ui.hidePopover();
    }
    const popoverEl = ui.getPopoverEl();
    const existingBox = isPopover
      ? (ui.isPopoverVisible() && popoverEl && popoverEl._ftTargetEl === el ? popoverEl : null)
      : ui.elToBox.get(el);
    const key = scheduler.makeCacheKey(text);
    const alreadyDoneBox = !force && existingBox && existingBox.isConnected && existingBox.dataset.ftKey === key && existingBox.dataset.ftState === 'done';

    const inFlow = isNextInReadingFlow(el);
    const cachedList = dom.getCachedParagraphs();
    if (cachedList.length > 0) {
      const cachedIdx = cachedList.indexOf(el);
      if (cachedIdx !== -1) lastReadIdx = cachedIdx;
    }

    let prevContext = '';
    if (settings.includeContext) {
      const prevList = dom.findAdjacentCandidates(el, 1, -1);
      if (prevList.length > 0) {
        prevContext = dom.extractCleanText(prevList[0]);
      }
    }

    const lookaheadCount = Math.max(0, Number(settings.lookaheadCount ?? DEFAULT_SETTINGS.lookaheadCount));
    const nextEls = lookaheadCount > 0 ? dom.findAdjacentCandidates(el, lookaheadCount, 1) : [];
    lastLookaheadEls.clear();
    const nextItems = [];
    let rollingPrev = text;
    for (let i = 0; i < nextEls.length; i++) {
      const nextEl = nextEls[i];
      lastLookaheadEls.add(nextEl);
      const nextText = dom.extractCleanText(nextEl);
      if (!shouldSkipText(nextText, settings.targetLang, { pageLang })) {
        // Per-language-pair guard: skip lookahead only for items whose own language pair is blocked
        if (settings.provider === 'chrome_local' && localAi.isLocalTextBlockedForPrefetch(nextText, settings.targetLang)) {
          continue;
        }
        nextItems.push({
          text: nextText,
          prevContext: settings.includeContext ? rollingPrev : '',
          codeTokens: settings.provider === 'chrome_local' ? dom.extractInlineCodeTokens(nextEl) : null
        });
        rollingPrev = nextText;
      }
    }

    const box = isPopover ? ui.getOrCreatePopover(el) : ui.createOrGetBox(el);
    if (!isPopover && settings.displayMode === 'focus_only') {
      const shifted = ui.removeOtherBoxesCompensated(box, el);
      if (shifted) {
        layoutShiftGuardUntil = Date.now() + 250;
      }
    }

    const codeTokens = settings.provider === 'chrome_local' ? dom.extractInlineCodeTokens(el) : null;

    if (alreadyDoneBox) {
      scheduler.requestFocus({ text, prevContext, codeTokens, force: false }, nextItems, {});
      ui.updateHud();
      return;
    }

    clearPrefetchTimer();
    clearHeadstartTimer();
    const isAlreadyCached = !force && scheduler.hasCached(text);
    const currentPairBlocked = settings.provider === 'chrome_local' && localAi.isLocalTextBlockedForPrefetch(text, settings.targetLang);
    const eagerPrefetch = !currentPairBlocked && (isAlreadyCached || inFlow || text.length < 120);
    const immediateNext = eagerPrefetch ? nextItems : [];
    let prefetchFired = eagerPrefetch;

    const fireSmartPrefetch = () => {
      if (prefetchFired || nextItems.length === 0) return;
      if (currentHoverEl !== el || !isActiveOnPage()) return;
      const filteredNext = settings.provider === 'chrome_local'
        ? nextItems.filter((item) => !localAi.isLocalTextBlockedForPrefetch(item.text, settings.targetLang))
        : nextItems;
      if (filteredNext.length === 0) return;
      prefetchFired = true;
      clearPrefetchTimer();
      scheduler.prefetch(filteredNext);
    };

    if (!eagerPrefetch && nextItems.length > 0) {
      prefetchTimer = setTimeout(fireSmartPrefetch, 280);
    }

    box.dataset.ftKey = key;
    box.dataset.ftState = 'loading';
    ui.renderBoxState(box, { status: 'loading', text: '' }, el);

    let aiStartedStreaming = false;
    if (!isAlreadyCached && settings.provider === 'openai_compat' && settings.hybridLocalDraft) {
      localAi.trySilentLocalDraft(text, settings.targetLang).then((draft) => {
        if (!draft || aiStartedStreaming || !isActiveOnPage()) return;
        if (box.dataset.ftKey !== key || box.dataset.ftState !== 'loading') return;
        ui.renderBoxState(box, { status: 'draft', text: draft }, el);
      });
    }

    const cancelFocus = scheduler.requestFocus(
      { text, prevContext, codeTokens, force },
      immediateNext,
      {
        onStart: ({ partialText }) => {
          if (!isActiveOnPage() || box.dataset.ftKey !== key) return;
          if (partialText) {
            aiStartedStreaming = true;
            ui.renderBoxState(box, { status: 'streaming', text: partialText }, el);
          }
        },
        onDelta: (_delta, fullSoFar) => {
          if (!isActiveOnPage() || box.dataset.ftKey !== key) return;
          aiStartedStreaming = true;
          box.dataset.ftState = 'streaming';
          ui.renderBoxState(box, { status: 'streaming', text: fullSoFar }, el);
        },
        onComplete: ({ text: finalText, cacheHit, globalCacheHit, inFlightHit, elapsedMs }) => {
          ui.activeCancelByEl.delete(el);
          if (!isActiveOnPage() || box.dataset.ftKey !== key) return;
          aiStartedStreaming = true;
          box.dataset.ftState = 'done';
          ui.renderBoxState(box, {
            status: 'done',
            text: finalText,
            cacheHit,
            globalCacheHit,
            inFlightHit,
            elapsedMs
          }, el);
          fireSmartPrefetch();
          ui.updateHud();
        },
        onError: (err) => {
          clearPrefetchTimer();
          ui.activeCancelByEl.delete(el);
          if (!isActiveOnPage() || box.dataset.ftKey !== key) return;
          aiStartedStreaming = true;
          if (err && err.isSameLanguage) {
            ui.getDismissedEls().add(el);
            if (isPopover) {
              ui.hidePopover();
            } else {
              if (box.parentNode) box.parentNode.removeChild(box);
              ui.activeBoxes.delete(box);
            }
            ui.updateHud();
            return;
          }
          box.dataset.ftState = 'error';
          ui.renderBoxState(box, {
            status: 'error',
            error: err && err.message ? err.message : '翻译请求失败',
            needsUserGesture: Boolean(err && err.needsUserGesture),
            availabilityStatus: err && err.availabilityStatus,
            sourceLanguage: err && err.sourceLanguage,
            targetLanguage: err && err.targetLanguage
          }, el);
          ui.updateHud();
        }
      }
    );

    ui.activeCancelByEl.set(el, cancelFocus);
    ui.updateHud();
  }

  document.addEventListener('mouseup', (ev) => {
    if (!isActiveOnPage() || !settings.enableSelectionExplain) return;
    // Capture composedPath SYNCHRONOUSLY during dispatch (ev.composedPath() returns [] inside setTimeout)
    const composedPath = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
    const deepTarget = composedPath.length > 0 ? composedPath[0] : dom.getEventDeepTarget(ev);
    if (deepTarget && dom.isOwnNode(deepTarget)) return;
    if (deepTarget && dom.deepClosest(deepTarget, 'input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;

    setTimeout(() => {
      if (!isActiveOnPage() || !settings.enableSelectionExplain) return;
      const selInfo = dom.extractSelectionFromEvent(ev, composedPath);
      if (!selInfo || !selInfo.text || !selInfo.range) return;
      if (shouldSkipSelection(selInfo.text, settings.targetLang)) return;

      const rect = selInfo.range.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) return;

      const anchorEl = dom.findTranslatableElement(selInfo.commonAncestor);
      const surroundingText = anchorEl ? dom.extractCleanText(anchorEl) : '';
      ui.showSelectionButton(selInfo.text, surroundingText, rect, anchorEl);
    }, 10);
  });

  function runScrollSettleShadowPrefetch() {
    if (!isActiveOnPage() || !settings.shadowPrefetch) return;
    if (document.visibilityState === 'hidden') return;
    if (window !== window.top) return;

    warmupConnectionOnce();

    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const probePoints = [];
    if (lastMoveX > 0 && lastMoveY > 0 && lastMoveX < vw && lastMoveY < vh) {
      probePoints.push([lastMoveX, lastMoveY]);
    }
    probePoints.push([Math.round(vw * 0.45), Math.round(vh * 0.32)]);
    probePoints.push([Math.round(vw * 0.45), Math.round(vh * 0.52)]);

    for (let i = 0; i < probePoints.length; i++) {
      const [px, py] = probePoints[i];
      let hitEl = null;
      try {
        const stack = document.elementsFromPoint(px, py);
        for (let j = 0; j < stack.length; j++) {
          const cand = dom.findTranslatableElement(stack[j]);
          if (cand) {
            hitEl = cand;
            break;
          }
        }
      } catch (_err) {}
      if (hitEl) {
        const txt = dom.extractCleanText(hitEl);
        if (txt && !scheduler.hasCached(txt)) {
          if (settings.provider === 'chrome_local' && localAi.isLocalTextBlockedForPrefetch(txt, settings.targetLang)) {
            continue;
          }
          const codeTokens = settings.provider === 'chrome_local' ? dom.extractInlineCodeTokens(hitEl) : null;
          scheduler.prefetch([{ text: txt, prevContext: '', codeTokens }]);
          lastLookaheadEls.add(hitEl);
          return;
        }
      }
    }
  }

  window.addEventListener(
    'scroll',
    () => {
      if (!isActiveOnPage() || !settings.shadowPrefetch) return;
      if (scrollSettleTimer) clearTimeout(scrollSettleTimer);
      scrollSettleTimer = setTimeout(() => {
        scrollSettleTimer = null;
        runScrollSettleShadowPrefetch();
      }, 320);
    },
    { passive: true }
  );

  function scheduleHover(el, ev) {
    if (hoverTimer) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
    clearHeadstartTimer();
    if (!isActiveOnPage() || !el) return;
    if (!isTriggerSatisfied(ev)) return;

    const baseDelay = Math.max(40, Number(settings.hoverDelayMs ?? DEFAULT_SETTINGS.hoverDelayMs));
    const elText = dom.extractCleanText(el);
    const cached = Boolean(elText && scheduler.hasCached(elText));
    const inFlow = isNextInReadingFlow(el);

    if (cached && inFlow) {
      triggerFocusTranslation(el);
      return;
    }

    let delay = baseDelay;
    if (cached) {
      delay = Math.min(baseDelay, 25);
    } else if (inFlow) {
      delay = Math.min(baseDelay, 95);
    } else if (lastMoveSpeed < 0.35) {
      delay = Math.min(baseDelay, 140);
    }

    const blockHeadstart = settings.provider === 'chrome_local' && localAi.isLocalTextBlockedForPrefetch(elText, settings.targetLang);
    if (!cached && !blockHeadstart && elText && delay >= 120) {
      const headstartMs = Math.max(45, Math.min(85, Math.round(delay * 0.45)));
      headstartTimer = setTimeout(() => {
        headstartTimer = null;
        if (currentHoverEl === el && isActiveOnPage() && !scheduler.hasCached(elText)) {
          const codeTokens = settings.provider === 'chrome_local' ? dom.extractInlineCodeTokens(el) : null;
          scheduler.prefetch([{ text: elText, prevContext: '', codeTokens }]);
        }
      }, headstartMs);
    }

    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      clearHeadstartTimer();
      if (currentHoverEl === el) {
        triggerFocusTranslation(el);
      }
    }, delay);
  }

  document.addEventListener(
    'mousemove',
    (ev) => {
      checkSpaUrlChange();
      const now = Date.now();
      if (lastMoveTime > 0 && lastMoveX >= 0) {
        const dt = Math.max(1, now - lastMoveTime);
        const dist = Math.hypot(ev.clientX - lastMoveX, ev.clientY - lastMoveY);
        lastMoveSpeed = dist / dt;
      }
      lastMoveX = ev.clientX;
      lastMoveY = ev.clientY;
      lastMoveTime = now;

      lastPointerEvent = {
        altKey: ev.altKey,
        shiftKey: ev.shiftKey,
        ctrlKey: ev.ctrlKey,
        metaKey: ev.metaKey
      };

      if (!isActiveOnPage()) {
        if (!isExtensionContextAlive()) {
          deactivateOnPage();
        } else {
          ui.clearHighlight();
        }
        return;
      }

      warmupConnectionOnce();

      if (ev.buttons !== 0) {
        return;
      }

      const target = dom.getEventDeepTarget(ev);
      ui.handlePopoverMouseMove(target);

      if (now < layoutShiftGuardUntil) {
        return;
      }

      if (target && dom.isOwnNode(target)) {
        return;
      }

      const candidate = dom.findTranslatableElement(target);
      const dismissedEls = ui.getDismissedEls();
      if (candidate === currentHoverEl) {
        if (candidate && !hoverTimer && !dismissedEls.has(candidate) && isTriggerSatisfied(ev)) {
          const isPopover = dom.shouldUsePopoverFor(candidate);
          const popoverEl = ui.getPopoverEl();
          const existingBox = isPopover
            ? (ui.isPopoverVisible() && popoverEl && popoverEl._ftTargetEl === candidate ? popoverEl : null)
            : ui.elToBox.get(candidate);
          if (!existingBox || !existingBox.isConnected) {
            scheduleHover(candidate, ev);
          }
        }
        return;
      }

      if (currentHoverEl) {
        dismissedEls.delete(currentHoverEl);
      }

      currentHoverEl = candidate;
      ui.setHighlight(candidate);

      if (hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
      clearHeadstartTimer();
      clearPrefetchTimer();

      if (candidate) {
        scheduleHover(candidate, ev);
      }
    },
    { passive: true }
  );

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      ui.hidePopover();
      ui.clearSelectionUi();
      ui.clearHighlight();
      return;
    }

    lastPointerEvent = {
      altKey: ev.altKey,
      shiftKey: ev.shiftKey,
      ctrlKey: ev.ctrlKey,
      metaKey: ev.metaKey
    };

    if (!isActiveOnPage()) return;

    if (currentHoverEl && isTriggerSatisfied(lastPointerEvent)) {
      const isPopover = dom.shouldUsePopoverFor(currentHoverEl);
      const popoverEl = ui.getPopoverEl();
      const box = isPopover
        ? (ui.isPopoverVisible() && popoverEl && popoverEl._ftTargetEl === currentHoverEl ? popoverEl : null)
        : ui.elToBox.get(currentHoverEl);
      if (!box || !box.isConnected) {
        triggerFocusTranslation(currentHoverEl);
      }
    }
  });

  function setEnabled(nextEnabled) {
    settings.enabled = Boolean(nextEnabled);
    if (!settings.enabled) {
      deactivateOnPage();
      ui.showToast('指译：已暂停');
    } else {
      ui.showToast('指译：已开启');
    }
    if (hasChromeStorage()) {
      try {
        chrome.storage.local.set({ enabled: settings.enabled });
      } catch (_err) {}
    }
    ui.updateHud();
  }

  function deactivateOnPage() {
    currentHoverEl = null;
    if (hoverTimer) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
    if (scrollSettleTimer) {
      clearTimeout(scrollSettleTimer);
      scrollSettleTimer = null;
    }
    clearHeadstartTimer();
    clearPrefetchTimer();
    scheduler.cancelAllInFlight();
    ui.clearHighlight();
    ui.clearAllBoxes();
    ui.clearSelectionUi();
    ui.updateHud();
  }

  function applySettingsUpdate(nextSettings) {
    settingsLoaded = true;
    const prevProvider = settings.provider;
    const prevModel = settings.model;
    const prevLang = settings.targetLang;
    const prevApiUrl = settings.apiUrl;
    const prevApiKey = settings.apiKey;
    const prevIncludeContext = settings.includeContext;
    const prevDisplayMode = settings.displayMode;
    const prevBoxStyle = settings.boxStyle;

    settings = Object.assign({}, DEFAULT_SETTINGS, nextSettings || {});
    if (settings.provider !== 'chrome_local' && settings.provider !== 'openai_compat') {
      settings.provider = 'chrome_local';
    }

    if (prevProvider !== settings.provider || prevLang !== settings.targetLang) {
      localAi.clearLocalTranslatorCache();
    }

    if (
      prevProvider !== settings.provider ||
      prevModel !== settings.model ||
      prevLang !== settings.targetLang ||
      prevApiUrl !== settings.apiUrl ||
      prevApiKey !== settings.apiKey ||
      prevIncludeContext !== settings.includeContext
    ) {
      scheduler.clearCache();
      ui.clearAllBoxes();
      ui.clearSelectionUi();
    } else if (prevDisplayMode !== settings.displayMode) {
      ui.clearAllBoxes();
    } else if (prevBoxStyle !== settings.boxStyle) {
      ui.applyBoxStyleToAll();
    }

    if (!isActiveOnPage()) {
      deactivateOnPage();
      return;
    }
    ui.updateHud();
  }

  function handleSpaNavigate() {
    lastHref = window.location.href;
    dom.resetCachedParagraphs();
    lastReadIdx = -1;
    currentHoverEl = null;
    ui.resetDismissed();
    lastLookaheadEls.clear();
    if (hoverTimer) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
    if (scrollSettleTimer) {
      clearTimeout(scrollSettleTimer);
      scrollSettleTimer = null;
    }
    clearHeadstartTimer();
    clearPrefetchTimer();
    scheduler.cancelAllInFlight();
    ui.clearAllBoxes();
    ui.clearSelectionUi();
    ui.clearHighlight();
  }

  function checkSpaUrlChange() {
    const href = window.location.href;
    if (href !== lastHref) {
      handleSpaNavigate();
    }
  }

  try {
    const origPushState = window.history && window.history.pushState;
    if (typeof origPushState === 'function') {
      window.history.pushState = function () {
        const ret = origPushState.apply(this, arguments);
        checkSpaUrlChange();
        return ret;
      };
    }
    const origReplaceState = window.history && window.history.replaceState;
    if (typeof origReplaceState === 'function') {
      window.history.replaceState = function () {
        const ret = origReplaceState.apply(this, arguments);
        checkSpaUrlChange();
        return ret;
      };
    }
  } catch (_err) {}

  if (typeof window.navigation !== 'undefined' && window.navigation && typeof window.navigation.addEventListener === 'function') {
    try {
      window.navigation.addEventListener('navigatesuccess', checkSpaUrlChange);
    } catch (_err) {}
  }

  window.addEventListener('yt-navigate-finish', handleSpaNavigate);
  window.addEventListener('popstate', handleSpaNavigate);
  window.addEventListener('hashchange', checkSpaUrlChange);
  document.addEventListener('turbo:load', handleSpaNavigate);

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage && typeof chrome.runtime.onMessage.addListener === 'function') {
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'CACHE_CLEARED') {
        scheduler.clearCache();
        return;
      }
      if (msg.type === 'SETTINGS_SYNC' && msg.partial && typeof msg.partial === 'object') {
        applySettingsUpdate(Object.assign({}, settings, msg.partial));
      }
    });
  }

  // Resolve authoritative top-level tab hostname for nested/cross-origin iframes
  if (window !== window.top && typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
    const fallbackTimer = setTimeout(() => {
      topHostResolved = true;
    }, 300);
    try {
      chrome.runtime.sendMessage({ type: 'GET_TAB_HOST' }, (res) => {
        clearTimeout(fallbackTimer);
        topHostResolved = true;
        if (chrome.runtime && chrome.runtime.lastError) return;
        if (res && res.ok && res.hostname) {
          topFrameHostname = String(res.hostname).toLowerCase();
          if (!isActiveOnPage()) {
            deactivateOnPage();
          }
        }
      });
    } catch (_err) {
      clearTimeout(fallbackTimer);
      topHostResolved = true;
    }
  }

  if (hasChromeStorage()) {
    chrome.storage.local.get(DEFAULT_SETTINGS, (stored) => {
      applySettingsUpdate(stored);
    });

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      const updated = Object.assign({}, settings);
      for (const [key, diff] of Object.entries(changes)) {
        updated[key] = diff.newValue;
      }
      applySettingsUpdate(updated);
    });
  }
})();
