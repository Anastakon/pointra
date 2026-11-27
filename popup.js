/* global chrome, FocusFlowCore */
(function () {
  'use strict';

  const {
    DEFAULT_SETTINGS,
    PROVIDER_PRESETS,
    normalizeDomainRule,
    isDomainDisabled,
    isSameBaseLang,
    resolveLocalTargetLang,
    normalizeAvailabilityStatus,
    normalizeDownloadProgress,
    formatLocalTranslatorError
  } = FocusFlowCore;

  let state = Object.assign({}, DEFAULT_SETTINGS);
  let activeHost = '';
  let activeTabId = null;
  let localStatusRefreshSeq = 0;
  const resolvedPairCache = new Map();

  const SAMPLE_TEXT_BY_SRC = {
    en: 'Hello! Pointra pre-translation is working smoothly.',
    ja: 'こんにちは！指译 Pointra の事前翻訳は正常に動作しています。',
    ko: '안녕하세요! Pointra 사전 번역이 정상적으로 작동합니다.',
    zh: '你好！指译 Pointra 已准备就绪。',
    fr: 'Bonjour ! La pré-traduction Pointra fonctionne parfaitement.',
    de: 'Hallo! Die Pointra-Vorübersetzung funktioniert reibungslos.',
    es: '¡Hola! La pretraducción de Pointra funciona correctamente.'
  };

  const els = {
    enabled: document.getElementById('enabled'),
    siteBar: document.getElementById('siteBar'),
    siteDot: document.getElementById('siteDot'),
    siteHost: document.getElementById('siteHost'),
    toggleSiteBtn: document.getElementById('toggleSiteBtn'),
    disabledSitesBox: document.getElementById('disabledSitesBox'),
    triggerMode: document.getElementById('triggerMode'),
    lookaheadCount: document.getElementById('lookaheadCount'),
    lookaheadCountVal: document.getElementById('lookaheadCountVal'),
    hoverDelayMs: document.getElementById('hoverDelayMs'),
    hoverDelayMsVal: document.getElementById('hoverDelayMsVal'),
    targetLang: document.getElementById('targetLang'),
    displayMode: document.getElementById('displayMode'),
    boxStyle: document.getElementById('boxStyle'),
    hudPosition: document.getElementById('hudPosition'),
    showMetrics: document.getElementById('showMetrics'),
    includeContext: document.getElementById('includeContext'),
    shadowPrefetch: document.getElementById('shadowPrefetch'),
    hybridLocalDraftRow: document.getElementById('hybridLocalDraftRow'),
    hybridLocalDraft: document.getElementById('hybridLocalDraft'),
    downloadLocalDraftBtn: document.getElementById('downloadLocalDraftBtn'),
    enableSelectionExplain: document.getElementById('enableSelectionExplain'),
    providerTabs: document.getElementById('providerTabs'),
    tabChromeLocal: document.getElementById('tabChromeLocal'),
    panelOpenAI: document.getElementById('panelOpenAI'),
    panelChromeLocal: document.getElementById('panelChromeLocal'),
    presetPills: document.getElementById('presetPills'),
    apiUrl: document.getElementById('apiUrl'),
    model: document.getElementById('model'),
    apiKey: document.getElementById('apiKey'),
    keyHint: document.getElementById('keyHint'),
    toggleKeyBtn: document.getElementById('toggleKeyBtn'),
    localApiStatus: document.getElementById('localApiStatus'),
    localSourceLang: document.getElementById('localSourceLang'),
    localPackDownloadBtn: document.getElementById('localPackDownloadBtn'),
    testConnBtn: document.getElementById('testConnBtn'),
    openDemoBtn: document.getElementById('openDemoBtn'),
    testResult: document.getElementById('testResult'),
    globalCacheInfo: document.getElementById('globalCacheInfo'),
    clearGlobalCacheBtn: document.getElementById('clearGlobalCacheBtn')
  };

  function hasLocalTranslatorApi() {
    return typeof self !== 'undefined' && 'Translator' in self;
  }

  function saveState(partial) {
    state = Object.assign({}, state, partial);
    chrome.storage.local.set(partial);
    if (typeof activeTabId === 'number' && chrome.tabs && typeof chrome.tabs.sendMessage === 'function') {
      try {
        const res = chrome.tabs.sendMessage(activeTabId, { type: 'SETTINGS_SYNC', partial });
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch (_err) {}
    }
  }

  function syncLocalSourceSelect() {
    if (!els.localSourceLang) return 'en';
    const target = state.targetLang || 'zh-CN';
    let cur = els.localSourceLang.value || 'en';
    if (isSameBaseLang(cur, target)) {
      cur = isSameBaseLang('en', target) ? 'zh' : 'en';
      els.localSourceLang.value = cur;
    }
    // Disable the option matching targetLang base so users cannot pick same-language pair
    const options = els.localSourceLang.options;
    for (let i = 0; i < options.length; i++) {
      options[i].disabled = isSameBaseLang(options[i].value, target);
    }
    return cur;
  }

  function renderProviderPanels() {
    const supported = hasLocalTranslatorApi();
    if (els.tabChromeLocal) {
      els.tabChromeLocal.textContent = supported ? '端侧本地 ⚡' : '端侧本地';
    }

    const tabs = els.providerTabs.querySelectorAll('.tab');
    tabs.forEach((tab) => {
      tab.classList.toggle('active', tab.dataset.provider === state.provider);
    });

    els.panelOpenAI.classList.toggle('hidden', state.provider !== 'openai_compat');
    els.panelChromeLocal.classList.toggle('hidden', state.provider !== 'chrome_local');

    // Only show hybrid local draft toggle in openai_compat mode (avoid duplicate/irrelevant controls)
    const isOpenAI = state.provider === 'openai_compat';
    if (els.hybridLocalDraftRow) {
      els.hybridLocalDraftRow.classList.toggle('hidden', !isOpenAI);
    }
    if (!isOpenAI && els.downloadLocalDraftBtn) {
      els.downloadLocalDraftBtn.classList.add('hidden');
    }

    syncLocalSourceSelect();

    if (state.provider === 'chrome_local') {
      if (supported) {
        els.localApiStatus.textContent = '✅ 当前浏览器已支持端侧本地 Translator API（纯本地离线、无需 API Key）。选择源语言可查看或预下载离线小模型（下载期间请保持弹窗打开）。';
      } else {
        els.localApiStatus.textContent = '⚠️ 当前浏览器暂未开启端侧 Translator API（需 Chrome 138+ / Edge 148+ 桌面版）。建议先切回“AI 极速接口”。';
      }
    }
    refreshLocalDraftButton();
  }

  function renderPresetPills() {
    const pills = els.presetPills.querySelectorAll('.pill');
    pills.forEach((pill) => {
      pill.classList.toggle('active', pill.dataset.preset === state.preset);
    });
    const presetCfg = PROVIDER_PRESETS[state.preset];
    if (presetCfg && !presetCfg.needsKey) {
      els.keyHint.textContent = '(Ollama 本地可留空)';
    } else {
      els.keyHint.textContent = '(仅保存在本地浏览器)';
    }
  }

  function renderSiteControls() {
    const list = Array.isArray(state.disabledDomains) ? state.disabledDomains : [];
    if (activeHost) {
      els.siteBar.classList.remove('hidden');
      const normalizedActive = normalizeDomainRule(activeHost) || activeHost;
      els.siteHost.textContent = normalizedActive;
      els.siteHost.title = activeHost;
      const disabled = isDomainDisabled(activeHost, list);
      els.siteDot.classList.toggle('disabled', disabled);
      els.toggleSiteBtn.classList.toggle('is-disabled', disabled);
      els.toggleSiteBtn.textContent = disabled ? '已禁用 · 点击恢复' : '在此网站禁用';
    } else {
      els.siteBar.classList.add('hidden');
    }

    if (list.length === 0) {
      els.disabledSitesBox.classList.add('hidden');
      els.disabledSitesBox.replaceChildren();
      return;
    }

    els.disabledSitesBox.classList.remove('hidden');

    const header = document.createElement('div');
    header.className = 'disabled-sites-header';

    const title = document.createElement('span');
    title.textContent = `已禁用站点 (${list.length})`;

    const clearAllBtn = document.createElement('button');
    clearAllBtn.type = 'button';
    clearAllBtn.className = 'disabled-sites-clear';
    clearAllBtn.textContent = '全部恢复';
    clearAllBtn.addEventListener('click', () => {
      saveState({ disabledDomains: [] });
      renderSiteControls();
    });

    header.appendChild(title);
    header.appendChild(clearAllBtn);

    const scrollList = document.createElement('div');
    scrollList.className = 'disabled-sites-list';

    list.forEach((host) => {
      const chip = document.createElement('span');
      chip.className = 'site-chip';
      const label = document.createElement('span');
      label.className = 'site-chip-text';
      label.textContent = host;
      label.title = host;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.textContent = '×';
      rm.title = `恢复 ${host}`;
      rm.addEventListener('click', () => {
        const next = list.filter((h) => h !== host);
        saveState({ disabledDomains: next });
        renderSiteControls();
      });
      chip.appendChild(label);
      chip.appendChild(rm);
      scrollList.appendChild(chip);
    });

    els.disabledSitesBox.replaceChildren(header, scrollList);
  }

  function applyLocalPackButtonState(btn, status, src, tgt, showBtn, compact) {
    if (!btn) return;
    if (!showBtn) {
      btn.classList.add('hidden');
      return;
    }
    if (status === 'downloadable') {
      btn.disabled = false;
      btn.textContent = compact ? `⚡ 下载 (${src}→${tgt})` : `⚡ 一键下载端侧离线包 (${src} → ${tgt})`;
      btn.classList.remove('hidden');
    } else if (status === 'downloading') {
      btn.disabled = false;
      btn.textContent = compact ? `⏳ 下载中 (${src}→${tgt})` : `⏳ 离线包 (${src} → ${tgt}) 下载中，点击查看/继续`;
      btn.classList.remove('hidden');
    } else if (status === 'available') {
      btn.disabled = true;
      btn.textContent = compact ? `✅ 已就绪 (${src}→${tgt})` : `✅ 端侧离线包 (${src} → ${tgt}) 已就绪`;
      btn.classList.remove('hidden');
    } else {
      btn.classList.add('hidden');
    }
  }

  async function refreshLocalDraftButton() {
    const seq = ++localStatusRefreshSeq;
    const draftBtn = els.downloadLocalDraftBtn;
    const panelBtn = els.localPackDownloadBtn;
    const hasAvailability = hasLocalTranslatorApi() && typeof self.Translator.availability === 'function';

    const wantDraftBtn = state.provider === 'openai_compat' && Boolean(state.hybridLocalDraft);
    const wantPanelBtn = state.provider === 'chrome_local';

    if (!hasAvailability) {
      if (draftBtn) draftBtn.classList.add('hidden');
      if (panelBtn) panelBtn.classList.add('hidden');
      return;
    }

    const rawTarget = state.targetLang || 'zh-CN';
    const panelSrc = syncLocalSourceSelect();
    const draftSrc = rawTarget === 'en' ? 'zh' : 'en';

    try {
      if (wantPanelBtn) {
        if (draftBtn) draftBtn.classList.add('hidden');
        const resolved = await resolveLocalTargetLang(self.Translator, panelSrc, rawTarget);
        if (seq !== localStatusRefreshSeq) return;
        const tgt = resolved.targetLanguage;
        const status = resolved.status;
        resolvedPairCache.set(`${panelSrc}|${rawTarget}`, { src: panelSrc, tgt, status });

        applyLocalPackButtonState(panelBtn, status, panelSrc, tgt, true, true);
        if (els.localApiStatus) {
          if (status === 'available') {
            els.localApiStatus.textContent = `✅ 端侧离线语言包 (${panelSrc} → ${tgt}) 已就绪（纯本地离线、无需 API Key）。`;
          } else if (status === 'downloading') {
            els.localApiStatus.textContent = `⏳ 端侧离线语言包 (${panelSrc} → ${tgt}) 正在下载中，请保持弹窗或页面打开。`;
          } else if (status === 'downloadable') {
            els.localApiStatus.textContent = `⬇️ 当前浏览器支持端侧本地翻译，点击右侧按钮可预下载 ${panelSrc} → ${tgt} 离线小模型（下载期间请保持弹窗打开）。`;
          } else {
            els.localApiStatus.textContent = `⚠️ 当前浏览器暂不支持端侧 ${panelSrc} → ${rawTarget} 语言包，可切换其他源语言或切回“AI 极速接口”。`;
          }
        }
        return;
      }

      if (panelBtn) panelBtn.classList.add('hidden');

      if (wantDraftBtn) {
        const resolved = await resolveLocalTargetLang(self.Translator, draftSrc, rawTarget);
        if (seq !== localStatusRefreshSeq) return;
        const tgt = resolved.targetLanguage;
        const status = resolved.status;
        resolvedPairCache.set(`${draftSrc}|${rawTarget}`, { src: draftSrc, tgt, status });
        applyLocalPackButtonState(draftBtn, status, draftSrc, tgt, true, false);
      } else if (draftBtn) {
        draftBtn.classList.add('hidden');
      }
    } catch (_err) {
      if (seq !== localStatusRefreshSeq) return;
      if (draftBtn) draftBtn.classList.add('hidden');
      if (panelBtn) panelBtn.classList.add('hidden');
    }
  }

  function renderAll() {
    els.enabled.checked = Boolean(state.enabled);
    els.triggerMode.value = state.triggerMode;
    els.lookaheadCount.value = String(state.lookaheadCount);
    els.lookaheadCountVal.textContent = String(state.lookaheadCount);
    els.hoverDelayMs.value = String(state.hoverDelayMs);
    els.hoverDelayMsVal.textContent = String(state.hoverDelayMs);
    els.targetLang.value = state.targetLang;
    els.displayMode.value = state.displayMode;
    if (els.boxStyle) els.boxStyle.value = state.boxStyle || 'card';
    if (els.hudPosition) els.hudPosition.value = state.hudPosition || 'bottom_right';
    els.showMetrics.checked = Boolean(state.showMetrics);
    els.includeContext.checked = Boolean(state.includeContext);
    els.shadowPrefetch.checked = Boolean(state.shadowPrefetch);
    els.hybridLocalDraft.checked = Boolean(state.hybridLocalDraft);
    els.enableSelectionExplain.checked = Boolean(state.enableSelectionExplain);
    els.apiUrl.value = state.apiUrl || '';
    els.model.value = state.model || '';
    els.apiKey.value = state.apiKey || '';

    renderSiteControls();
    renderProviderPanels();
    renderPresetPills();
  }

  function showTestResult(ok, text) {
    els.testResult.classList.remove('hidden', 'ok', 'err');
    els.testResult.classList.add(ok ? 'ok' : 'err');
    els.testResult.textContent = text;
  }

  els.enabled.addEventListener('change', () => saveState({ enabled: els.enabled.checked }));
  els.triggerMode.addEventListener('change', () => saveState({ triggerMode: els.triggerMode.value }));
  els.targetLang.addEventListener('change', () => {
    saveState({ targetLang: els.targetLang.value });
    syncLocalSourceSelect();
    refreshLocalDraftButton();
  });
  els.displayMode.addEventListener('change', () => saveState({ displayMode: els.displayMode.value }));
  if (els.boxStyle) {
    els.boxStyle.addEventListener('change', () => saveState({ boxStyle: els.boxStyle.value }));
  }
  if (els.hudPosition) {
    els.hudPosition.addEventListener('change', () => saveState({ hudPosition: els.hudPosition.value }));
  }
  els.showMetrics.addEventListener('change', () => saveState({ showMetrics: els.showMetrics.checked }));
  els.includeContext.addEventListener('change', () => saveState({ includeContext: els.includeContext.checked }));
  els.shadowPrefetch.addEventListener('change', () => saveState({ shadowPrefetch: els.shadowPrefetch.checked }));
  els.hybridLocalDraft.addEventListener('change', () => {
    saveState({ hybridLocalDraft: els.hybridLocalDraft.checked });
    refreshLocalDraftButton();
  });
  els.enableSelectionExplain.addEventListener('change', () => saveState({ enableSelectionExplain: els.enableSelectionExplain.checked }));

  if (els.localSourceLang) {
    els.localSourceLang.addEventListener('change', () => {
      refreshLocalDraftButton();
    });
  }

  async function triggerLocalPackDownload(triggerBtn, sourceLanguage) {
    if (!hasLocalTranslatorApi()) return;
    const rawTarget = state.targetLang || 'zh-CN';
    const src = sourceLanguage || (rawTarget === 'en' ? 'zh' : 'en');
    const compact = triggerBtn === els.localPackDownloadBtn;

    const setBtnText = (disabled, text) => {
      if (triggerBtn) {
        triggerBtn.disabled = disabled;
        triggerBtn.textContent = text;
      }
    };

    setBtnText(true, compact ? '下载中...' : '正在请求下载离线语言包（请保持弹窗打开）...');
    let translator = null;
    let tgt = rawTarget;
    try {
      const cached = resolvedPairCache.get(`${src}|${rawTarget}`);
      if (cached && cached.tgt) {
        tgt = cached.tgt;
        if (cached.status === 'unavailable') {
          throw new Error(`当前浏览器暂不支持 ${src} → ${rawTarget} 语言包`);
        }
      } else {
        const resolved = await resolveLocalTargetLang(self.Translator, src, rawTarget);
        tgt = resolved.targetLanguage;
        if (resolved.status === 'unavailable') {
          throw new Error(`当前浏览器暂不支持 ${src} → ${rawTarget} 语言包`);
        }
      }

      translator = await self.Translator.create({
        sourceLanguage: src,
        targetLanguage: tgt,
        monitor(m) {
          m.addEventListener('downloadprogress', (e) => {
            const pct = normalizeDownloadProgress(e);
            setBtnText(true, compact ? `下载 ${pct}%` : `正在下载离线语言包 ${pct}%（请保持弹窗打开）...`);
          });
        }
      });
      await translator.translate(SAMPLE_TEXT_BY_SRC[src] || 'Hello');
      resolvedPairCache.set(`${src}|${rawTarget}`, { src, tgt, status: 'available' });
      showTestResult(true, `✅ 端侧离线语言包 (${src} → ${tgt}) 下载并验证成功！`);
      refreshLocalDraftButton();
    } catch (err) {
      setBtnText(false, compact ? '⚡ 重试下载' : '⚡ 下载失败，点击重试');
      const hint = formatLocalTranslatorError(err, src, tgt, navigator.userAgent);
      showTestResult(false, `❌ ${hint}`);
    } finally {
      if (translator && typeof translator.destroy === 'function') {
        try { translator.destroy(); } catch (_e) {}
      }
    }
  }

  if (els.downloadLocalDraftBtn) {
    els.downloadLocalDraftBtn.addEventListener('click', () => {
      const src = (state.targetLang || 'zh-CN') === 'en' ? 'zh' : 'en';
      triggerLocalPackDownload(els.downloadLocalDraftBtn, src);
    });
  }
  if (els.localPackDownloadBtn) {
    els.localPackDownloadBtn.addEventListener('click', () => {
      const src = syncLocalSourceSelect();
      triggerLocalPackDownload(els.localPackDownloadBtn, src);
    });
  }

  els.toggleSiteBtn.addEventListener('click', () => {
    if (!activeHost) return;
    const rule = normalizeDomainRule(activeHost) || activeHost;
    const list = Array.isArray(state.disabledDomains) ? state.disabledDomains.slice() : [];
    const disabled = isDomainDisabled(activeHost, list);
    const next = disabled
      ? list.filter((h) => !isDomainDisabled(activeHost, [h]))
      : (list.some((h) => normalizeDomainRule(h) === rule) ? list : [...list, rule]);
    saveState({ disabledDomains: next });
    renderSiteControls();
  });

  els.lookaheadCount.addEventListener('input', () => {
    const val = Number(els.lookaheadCount.value);
    els.lookaheadCountVal.textContent = String(val);
    saveState({ lookaheadCount: val });
  });

  els.hoverDelayMs.addEventListener('input', () => {
    const val = Number(els.hoverDelayMs.value);
    els.hoverDelayMsVal.textContent = String(val);
    saveState({ hoverDelayMs: val });
  });

  els.providerTabs.addEventListener('click', (ev) => {
    const btn = ev.target.closest('.tab');
    if (!btn) return;
    saveState({ provider: btn.dataset.provider });
    renderProviderPanels();
  });

  function updateCurrentPresetConfig(partialFields) {
    const presetKey = state.preset || 'custom';
    const allConfigs = Object.assign({}, state.presetConfigs || {});
    const existing = Object.assign(
      { apiUrl: state.apiUrl || '', model: state.model || '', apiKey: state.apiKey || '' },
      allConfigs[presetKey] || {}
    );
    allConfigs[presetKey] = Object.assign(existing, partialFields);
    saveState(Object.assign({}, partialFields, { presetConfigs: allConfigs }));
  }

  els.presetPills.addEventListener('click', (ev) => {
    const btn = ev.target.closest('.pill');
    if (!btn) return;
    const presetKey = btn.dataset.preset;
    const preset = PROVIDER_PRESETS[presetKey];
    if (!preset) return;

    const allConfigs = Object.assign({}, state.presetConfigs || {});
    const prevKey = state.preset || 'custom';
    allConfigs[prevKey] = {
      apiUrl: els.apiUrl.value.trim(),
      model: els.model.value.trim(),
      apiKey: els.apiKey.value.trim()
    };

    const saved = allConfigs[presetKey] || {};
    const nextApiUrl = saved.apiUrl !== undefined && saved.apiUrl !== ''
      ? saved.apiUrl
      : (presetKey === 'custom' ? '' : preset.apiUrl);
    const nextModel = saved.model !== undefined && saved.model !== ''
      ? saved.model
      : (presetKey === 'custom' ? '' : preset.model);
    const nextApiKey = saved.apiKey !== undefined ? saved.apiKey : '';

    els.apiUrl.value = nextApiUrl;
    els.model.value = nextModel;
    els.apiKey.value = nextApiKey;

    saveState({
      preset: presetKey,
      apiUrl: nextApiUrl,
      model: nextModel,
      apiKey: nextApiKey,
      presetConfigs: allConfigs
    });
    renderPresetPills();
  });

  els.apiUrl.addEventListener('input', () => updateCurrentPresetConfig({ apiUrl: els.apiUrl.value.trim() }));
  els.model.addEventListener('input', () => updateCurrentPresetConfig({ model: els.model.value.trim() }));
  els.apiKey.addEventListener('input', () => updateCurrentPresetConfig({ apiKey: els.apiKey.value.trim() }));

  els.toggleKeyBtn.addEventListener('click', () => {
    const isPwd = els.apiKey.type === 'password';
    els.apiKey.type = isPwd ? 'text' : 'password';
    els.toggleKeyBtn.textContent = isPwd ? '隐藏' : '显示';
  });

  els.testConnBtn.addEventListener('click', async () => {
    els.testConnBtn.disabled = true;
    els.testConnBtn.textContent = '测试中...';
    els.testResult.classList.add('hidden');

    try {
      if (state.provider === 'chrome_local') {
        if (!hasLocalTranslatorApi()) {
          showTestResult(false, '当前浏览器不支持端侧 Translator API（需 Chrome 138+ / Edge 148+）。');
          return;
        }
        const started = Date.now();
        const rawTarget = state.targetLang || 'zh-CN';
        const sourceLanguage = syncLocalSourceSelect();
        const sampleText = SAMPLE_TEXT_BY_SRC[sourceLanguage] || SAMPLE_TEXT_BY_SRC.en;

        let targetLanguage = rawTarget;
        let translator = null;
        try {
          const cached = resolvedPairCache.get(`${sourceLanguage}|${rawTarget}`);
          if (cached && cached.tgt) {
            targetLanguage = cached.tgt;
            if (cached.status === 'unavailable') {
              showTestResult(false, `❌ 当前浏览器暂不支持端侧 ${sourceLanguage} → ${rawTarget} 语言包。`);
              return;
            }
          } else {
            const resolved = await resolveLocalTargetLang(self.Translator, sourceLanguage, rawTarget);
            targetLanguage = resolved.targetLanguage;
            if (resolved.status === 'unavailable') {
              showTestResult(false, `❌ 当前浏览器暂不支持端侧 ${sourceLanguage} → ${rawTarget} 语言包。`);
              return;
            }
          }

          translator = await self.Translator.create({
            sourceLanguage,
            targetLanguage,
            monitor(m) {
              m.addEventListener('downloadprogress', (e) => {
                const pct = normalizeDownloadProgress(e);
                els.testConnBtn.textContent = `下载中 ${pct}%...`;
              });
            }
          });
          const output = await translator.translate(sampleText);
          const ms = Math.max(1, Date.now() - started);

          let detectorNote = '';
          if ('LanguageDetector' in self && typeof self.LanguageDetector.availability === 'function') {
            try {
              const detStatus = normalizeAvailabilityStatus(await self.LanguageDetector.availability());
              detectorNote = detStatus === 'available' ? ' · 语种检测已就绪' : ` · 语种检测:${detStatus}`;
            } catch (_e) {}
          }

          resolvedPairCache.set(`${sourceLanguage}|${rawTarget}`, { src: sourceLanguage, tgt: targetLanguage, status: 'available' });
          showTestResult(true, `✅ 本地端侧翻译成功 (${sourceLanguage} → ${targetLanguage}, ${ms}ms${detectorNote})：${output}`);
          refreshLocalDraftButton();
          return;
        } catch (localErr) {
          showTestResult(false, `❌ ${formatLocalTranslatorError(localErr, sourceLanguage, targetLanguage, navigator.userAgent)}`);
          return;
        } finally {
          if (translator && typeof translator.destroy === 'function') {
            try { translator.destroy(); } catch (_e) {}
          }
        }
      }

      const res = await chrome.runtime.sendMessage({
        type: 'TEST_CONNECTION',
        settings: state
      });
      if (res && res.ok) {
        showTestResult(true, `✅ 连接成功 (${res.elapsedMs}ms)：${res.translation}`);
      } else {
        showTestResult(false, `❌ ${res && res.error ? res.error : '测试失败'}`);
      }
    } catch (err) {
      showTestResult(false, `❌ ${err && err.message ? err.message : '测试失败'}`);
    } finally {
      els.testConnBtn.disabled = false;
      els.testConnBtn.textContent = '测试连接';
    }
  });

  els.openDemoBtn.addEventListener('click', () => {
    const url = chrome.runtime.getURL('demo.html');
    chrome.tabs.create({ url });
  });

  if (chrome.tabs && typeof chrome.tabs.query === 'function') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = Array.isArray(tabs) ? tabs[0] : null;
      activeTabId = tab && typeof tab.id === 'number' ? tab.id : null;
      if (tab && tab.url) {
        try {
          const u = new URL(tab.url);
          if (u.protocol === 'http:' || u.protocol === 'https:') {
            activeHost = u.hostname.toLowerCase();
          }
        } catch (_err) {
          activeHost = '';
        }
      }
      renderSiteControls();
    });
  }

  async function refreshGlobalCacheInfo() {
    if (!els.globalCacheInfo) return;
    try {
      const res = await chrome.runtime.sendMessage({ type: 'CACHE_STATS' });
      const count = res && res.ok ? Number(res.count || 0) : 0;
      els.globalCacheInfo.textContent = `跨标签页全局缓存：已存 ${count} / 5000 段`;
    } catch (_err) {
      els.globalCacheInfo.textContent = '跨标签页全局缓存：已启用';
    }
  }

  if (els.clearGlobalCacheBtn) {
    els.clearGlobalCacheBtn.addEventListener('click', async () => {
      els.clearGlobalCacheBtn.disabled = true;
      els.clearGlobalCacheBtn.textContent = '清空中...';
      try {
        await chrome.runtime.sendMessage({ type: 'CACHE_CLEAR' });
        await refreshGlobalCacheInfo();
        showTestResult(true, '✅ 已清空全部跨标签页持久化翻译缓存。');
      } catch (_err) {
        showTestResult(false, '❌ 清空缓存失败，请重试。');
      } finally {
        els.clearGlobalCacheBtn.disabled = false;
        els.clearGlobalCacheBtn.textContent = '清空缓存';
      }
    });
  }

  chrome.storage.local.get(DEFAULT_SETTINGS, (stored) => {
    state = Object.assign({}, DEFAULT_SETTINGS, stored || {});
    if (state.provider !== 'chrome_local' && state.provider !== 'openai_compat') {
      state.provider = 'chrome_local';
      chrome.storage.local.set({ provider: 'chrome_local' });
    }
    renderAll();
    refreshGlobalCacheInfo();
  });
})();
