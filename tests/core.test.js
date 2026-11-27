const assert = require('node:assert/strict');
const core = require('../core.js');

const {
  shouldSkipText,
  parseSSELines,
  buildTranslationPrompt,
  LookaheadScheduler
} = core;

function testShouldSkipText() {
  assert.equal(shouldSkipText('', 'zh-CN'), true);
  assert.equal(shouldSkipText('Hi', 'zh-CN'), true);
  assert.equal(shouldSkipText('1234567890', 'zh-CN'), true);
  assert.equal(shouldSkipText('https://example.com/docs/intro', 'zh-CN'), true);

  // Already in target language -> skip
  assert.equal(shouldSkipText('这是一段足够长的纯中文说明文字，不需要再次翻译成中文。', 'zh-CN'), true);
  assert.equal(shouldSkipText('使用 Cerebras / Groq 极速推理 API 可以降低延迟', 'zh-CN'), true);
  assert.equal(shouldSkipText('This is a sufficiently long English sentence for testing.', 'en'), true);
  assert.equal(shouldSkipText('これは日本語のテスト文章です。翻訳をスキップします。', 'ja'), true);

  // Foreign text -> do NOT skip (including punchy YouTube/X comments >= 5 chars)
  assert.equal(shouldSkipText('So true!', 'zh-CN'), false);
  assert.equal(shouldSkipText('This is a sufficiently long English paragraph that should be translated.', 'zh-CN'), false);
  assert.equal(shouldSkipText('这是一段需要被翻译成英文的中文技术段落。', 'en'), false);
  assert.equal(shouldSkipText('これはテスト用の日本語の段落です。', 'zh-CN'), false);
}

function testParseSSELines() {
  const chunk1 = 'data: {"choices":[{"delta":{"content":"你好"}}]}\n\ndata: {"choices":[{"delta":{"con';
  const r1 = parseSSELines(chunk1);
  assert.deepEqual(r1.deltas, ['你好']);
  assert.equal(r1.done, false);
  assert.equal(r1.remaining, 'data: {"choices":[{"delta":{"con');

  const chunk2 = r1.remaining + 'tent":"，世界"}}]}\r\n' +
    'data: {"choices":[],"usage":{"prompt_tokens":42,"completion_tokens":8,"total_tokens":50}}\r\n' +
    'data: {invalid json}\r\ndata: [DONE]\r\n';
  const r2 = parseSSELines(chunk2);
  assert.deepEqual(r2.deltas, ['，世界']);
  assert.equal(r2.done, true);
  assert.equal(r2.remaining, '');
  assert.deepEqual(r2.usage, { prompt_tokens: 42, completion_tokens: 8, total_tokens: 50 });
}

function testBuildTranslationPrompt() {
  const leanMsgs = buildTranslationPrompt('Target text here.', 'zh-CN', 'Previous sentence context.', false);
  assert.equal(leanMsgs.length, 2);
  assert.equal(leanMsgs[0].role, 'system');
  assert.equal(leanMsgs[1].content, 'Target text here.');

  const longCtx = 'A'.repeat(200);
  const ctxMsgs = buildTranslationPrompt('Target text here.', 'zh-CN', longCtx, true);
  assert.ok(ctxMsgs[1].content.includes('Context(do not translate): '));
  const ctxLine = ctxMsgs[1].content.split('\n')[0].replace('Context(do not translate): ', '');
  assert.equal(ctxLine.length, 120);
  assert.ok(ctxMsgs[1].content.includes('Target text here.'));
}

function testSchedulerLookaheadAndConcurrency() {
  const calls = [];
  const callbacksByKey = new Map();

  const scheduler = new LookaheadScheduler({
    getSettings: () => ({
      provider: 'openai_compat',
      model: 'fast-model',
      targetLang: 'zh-CN',
      lookaheadCount: 2,
      maxConcurrentPrefetch: 2
    }),
    transport: (req, cb) => {
      calls.push({ text: req.text, isPrefetch: req.isPrefetch });
      callbacksByKey.set(req.text, cb);
      return () => {};
    }
  });

  const p0 = { text: 'Paragraph zero is about browsers.', prevContext: '' };
  const p1 = { text: 'Paragraph one explains lookahead caching.', prevContext: p0.text };
  const p2 = { text: 'Paragraph two covers local inference models.', prevContext: p1.text };
  const p3 = { text: 'Paragraph three summarizes interaction design.', prevContext: p2.text };

  let p0Result = null;
  scheduler.requestFocus(p0, [p1, p2, p3], {
    onDelta: () => {},
    onComplete: (res) => {
      p0Result = res;
    }
  });

  // Immediately triggers P0 (focus) + P1, P2 (2 prefetches, matching lookaheadCount=2 & maxConcurrentPrefetch=2)
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0], { text: p0.text, isPrefetch: false });
  assert.deepEqual(calls[1], { text: p1.text, isPrefetch: true });
  assert.deepEqual(calls[2], { text: p2.text, isPrefetch: true });

  // Finish P0 and P1
  callbacksByKey.get(p0.text).onDelta('第零段');
  callbacksByKey.get(p0.text).onComplete('第零段是关于浏览器的。');
  assert.equal(p0Result.cacheHit, false);
  assert.equal(p0Result.text, '第零段是关于浏览器的。');

  callbacksByKey.get(p1.text).onComplete('第一段解释预加载缓存。');

  // Now focus P1 -> should hit cache at 0ms and enqueue P3 (P2 is still in-flight!)
  let p1Result = null;
  scheduler.requestFocus(p1, [p2, p3], {
    onComplete: (res) => {
      p1Result = res;
    }
  });

  assert.equal(p1Result.cacheHit, true);
  assert.equal(p1Result.elapsedMs, 0);
  assert.equal(p1Result.text, '第一段解释预加载缓存。');
  // P3 should now start as prefetch because P1 freed a prefetch slot
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[3], { text: p3.text, isPrefetch: true });

  // Focus P2 while P2 is still in-flight -> should attach without starting a duplicate API call!
  callbacksByKey.get(p2.text).onDelta('第二段');
  let p2Replayed = '';
  let p2Result = null;
  scheduler.requestFocus(p2, [p3], {
    onDelta: (_d, full) => {
      p2Replayed = full;
    },
    onComplete: (res) => {
      p2Result = res;
    }
  });

  assert.equal(calls.length, 4, 'Must not fire duplicate request for in-flight P2');
  assert.equal(p2Replayed, '第二段');

  callbacksByKey.get(p2.text).onDelta('涵盖本地推理模型。');
  callbacksByKey.get(p2.text).onComplete('第二段涵盖本地推理模型。');
  assert.equal(p2Result.inFlightHit, true);
  assert.equal(p2Result.text, '第二段涵盖本地推理模型。');

  const stats = scheduler.getStats();
  assert.equal(stats.focusCount, 3);
  assert.equal(stats.prefetchHits, 2); // P1 cache hit + P2 in-flight prefetch upgrade
  assert.equal(stats.inFlightHits, 1);
  assert.equal(stats.apiCalls, 4);
}

function testSchedulerEdgeCases() {
  // 1. makeCacheKey distinguishes different apiUrl values for openai_compat
  let currentUrl = 'https://api.deepseek.com/v1/chat/completions';
  const sUrl = new LookaheadScheduler({
    getSettings: () => ({
      provider: 'openai_compat',
      apiUrl: currentUrl,
      model: 'shared-model',
      targetLang: 'zh-CN'
    }),
    transport: () => () => {}
  });
  const keyA = sUrl.makeCacheKey('Same paragraph.');
  currentUrl = 'https://api.groq.com/openai/v1/chat/completions';
  const keyB = sUrl.makeCacheKey('Same paragraph.');
  assert.notEqual(keyA, keyB);

  // 2. hasCached + cancel focus cleans inFlight + error rolls back shownKeys/focusCount + sync throw safe
  let transportCalls = 0;
  let cancelInvoked = 0;
  let mode = 'hang';
  const savedCallbacks = [];

  const scheduler = new LookaheadScheduler({
    getSettings: () => ({
      provider: 'openai_compat',
      apiUrl: 'https://example.com',
      model: 'fast',
      targetLang: 'zh-CN',
      lookaheadCount: 0,
      maxConcurrentPrefetch: 1
    }),
    transport: (_req, cb) => {
      transportCalls += 1;
      if (mode === 'throw') {
        throw new Error('Sync failure');
      }
      savedCallbacks.push(cb);
      return () => {
        cancelInvoked += 1;
      };
    }
  });

  const item = { text: 'First test paragraph for cancel and retry.', prevContext: '' };
  assert.equal(scheduler.hasCached(item.text), false);

  // Start and cancel immediately -> must clear inFlight so retry starts a new request
  const cancelFirst = scheduler.requestFocus(item, [], {});
  assert.equal(transportCalls, 1);
  cancelFirst();
  assert.equal(cancelInvoked, 1);

  // Stale callback after cancel must be ignored
  savedCallbacks[0].onComplete('不应该写入缓存');
  assert.equal(scheduler.hasCached(item.text), false);

  // Re-focus triggers fresh transport call and fails -> focusCount must roll back
  let errCaptured = null;
  scheduler.requestFocus(item, [], {
    onError: (e) => {
      errCaptured = e;
    }
  });
  assert.equal(transportCalls, 2);
  savedCallbacks[1].onError(new Error('Network down'));
  assert.equal(errCaptured.message, 'Network down');
  assert.equal(scheduler.getStats().focusCount, 0);

  // Sync throw must not leak inFlight or crash
  mode = 'throw';
  let syncErr = null;
  scheduler.requestFocus(item, [], {
    onError: (e) => {
      syncErr = e;
    }
  });
  assert.equal(syncErr.message, 'Sync failure');
  assert.equal(scheduler.inFlight.size, 0);
  assert.equal(scheduler.getStats().focusCount, 0);

  // Finally succeed -> hasCached becomes true
  mode = 'ok';
  let okRes = null;
  scheduler.requestFocus(item, [], {
    onComplete: (res) => {
      okRes = res;
    }
  });
  savedCallbacks[2].onComplete('成功译文');
  assert.equal(okRes.text, '成功译文');
  assert.equal(scheduler.hasCached(item.text), true);
  assert.equal(scheduler.getStats().focusCount, 1);
}

function testSchedulerPersistenceAndTokenStats() {
  const backing = new Map();
  const storage = {
    get: (k) => backing.get(k) || null,
    set: (k, v) => backing.set(k, v),
    remove: (k) => backing.delete(k),
    clear: () => backing.clear()
  };

  let calls1 = 0;
  const cbs1 = [];
  const sharedSettings = () => ({
    provider: 'openai_compat',
    apiUrl: 'https://api.deepseek.com/v1/chat/completions',
    model: 'deepseek-flash',
    targetLang: 'zh-CN',
    includeContext: false,
    lookaheadCount: 1,
    maxConcurrentPrefetch: 1
  });

  const s1 = new LookaheadScheduler({
    getSettings: sharedSettings,
    storage,
    transport: (_req, cb) => {
      calls1 += 1;
      cbs1.push(cb);
      return () => {};
    }
  });

  const p0 = { text: 'Smart lookahead waits before prefetching.', prevContext: '' };
  const p1 = { text: 'Session cache survives page reloads.', prevContext: p0.text };

  // Focus p0 without immediate nextItems, then trigger smart prefetch(p1)
  s1.requestFocus(p0, [], { onComplete: () => {} });
  assert.equal(calls1, 1);
  cbs1[0].onComplete('智能预加载会在确认阅读后再预翻。', {
    prompt_tokens: 30,
    completion_tokens: 15,
    total_tokens: 45
  });
  s1.prefetch([p1]);
  assert.equal(calls1, 2);
  // Complete p1 without exact usage -> falls back to token estimation
  cbs1[1].onComplete('会话缓存可在刷新页面后复用。', null);

  const stats1 = s1.getStats();
  assert.equal(stats1.usageExact, true);
  assert.ok(stats1.promptTokens > 30);
  assert.ok(stats1.completionTokens > 15);
  assert.equal(stats1.totalTokens, stats1.promptTokens + stats1.completionTokens);

  // Fresh scheduler instance (simulating page reload) hits persistent storage at 0ms
  let calls2 = 0;
  const cbs2 = [];
  const s2 = new LookaheadScheduler({
    getSettings: sharedSettings,
    storage,
    transport: (_req, cb) => {
      calls2 += 1;
      cbs2.push(cb);
      return () => {};
    }
  });

  assert.equal(s2.hasCached(p1.text), true);
  let p1ReloadRes = null;
  s2.requestFocus(p1, [], {
    onComplete: (res) => {
      p1ReloadRes = res;
    }
  });
  assert.equal(calls2, 0);
  assert.equal(p1ReloadRes.cacheHit, true);
  assert.equal(p1ReloadRes.elapsedMs, 0);
  assert.equal(p1ReloadRes.text, '会话缓存可在刷新页面后复用。');

  // invalidate(p1) removes from both memory and storage, forcing fresh API call
  s2.invalidate(p1.text);
  assert.equal(s2.hasCached(p1.text), false);
  s2.requestFocus(p1, [], { onComplete: () => {} });
  assert.equal(calls2, 1);
  assert.equal(core.DEFAULT_SETTINGS.hybridLocalDraft, true);
  assert.equal(core.DEFAULT_SETTINGS.shadowPrefetch, true);
  assert.equal(core.DEFAULT_SETTINGS.lookaheadCount, 1);
  assert.equal(core.DEFAULT_SETTINGS.includeContext, false);
  assert.equal(core.DEFAULT_SETTINGS.enableSelectionExplain, true);
  assert.deepEqual(core.DEFAULT_SETTINGS.disabledDomains, []);
  assert.deepEqual(core.DEFAULT_SETTINGS.presetConfigs, {});

  // Global L2 cache hit (meta.globalCacheHit=true): 0 tokens, rolls back apiCalls, triggers onInvalidate hook
  const invalidatedKeys = [];
  const s3 = new LookaheadScheduler({
    getSettings: sharedSettings,
    onInvalidate: (k) => invalidatedKeys.push(k),
    transport: (_req, cb) => {
      cb.onComplete('跨标签页全局缓存命中译文', null, { globalCacheHit: true });
      return () => {};
    }
  });
  let gRes = null;
  s3.requestFocus({ text: 'Cross tab cached paragraph.', prevContext: '' }, [], {
    onComplete: (r) => { gRes = r; }
  });
  assert.equal(gRes.globalCacheHit, true);
  assert.equal(gRes.text, '跨标签页全局缓存命中译文');
  const gStats = s3.getStats();
  assert.equal(gStats.apiCalls, 0);
  assert.equal(gStats.totalTokens, 0);
  assert.equal(gStats.globalCacheHits, 1);
  assert.equal(gStats.prefetchHits, 1);

  s3.invalidate('Cross tab cached paragraph.');
  assert.equal(invalidatedKeys.length, 1);
}

function testDomainAndSelectionHelpers() {
  const {
    isDomainDisabled,
    shouldSkipSelection,
    buildSelectionPrompt,
    isSameBaseLang,
    detectScriptLangHint,
    isInlineFormattingTag,
    isBlockOrCustomTag
  } = core;

  assert.equal(isInlineFormattingTag('SPAN'), true);
  assert.equal(isInlineFormattingTag('code'), true);
  assert.equal(isInlineFormattingTag('YTD-WATCH-METADATA'), false);
  assert.equal(isBlockOrCustomTag('DIV'), true);
  assert.equal(isBlockOrCustomTag('YTD-WATCH-METADATA'), true);
  assert.equal(isBlockOrCustomTag('SHREDDIT-POST'), true);
  assert.equal(isBlockOrCustomTag('SPAN'), false);

  assert.equal(isSameBaseLang('zh-Hans', 'zh-CN'), true);
  assert.equal(isSameBaseLang('zh-Hant', 'zh-TW'), true);
  assert.equal(isSameBaseLang('en-US', 'en'), true);
  assert.equal(isSameBaseLang('ja', 'zh-CN'), false);

  assert.equal(detectScriptLangHint('【30分耐久フリーBGM】10℃ / しゃろう【公式】'), 'ja');
  assert.equal(detectScriptLangHint('안녕하세요 테스트'), 'ko');
  assert.equal(detectScriptLangHint('Hello world'), null);

  assert.equal(core.normalizeDomainRule('WWW.Bilibili.com'), 'bilibili.com');
  assert.equal(core.normalizeDomainRule('https://www.zhihu.com/question/123'), 'zhihu.com');
  assert.equal(core.normalizeDomainRule('foo.github.io'), 'foo.github.io');

  assert.equal(isDomainDisabled('www.zhihu.com', ['www.zhihu.com', 'localhost']), true);
  assert.equal(isDomainDisabled('WWW.ZHIHU.COM', ['www.zhihu.com']), true);
  assert.equal(isDomainDisabled('zhihu.com', ['www.zhihu.com']), true);
  assert.equal(isDomainDisabled('zhuanlan.zhihu.com', ['www.zhihu.com']), true);
  assert.equal(isDomainDisabled('space.bilibili.com', ['bilibili.com']), true);
  assert.equal(isDomainDisabled('notzhihu.com', ['zhihu.com']), false);
  assert.equal(isDomainDisabled('bar.github.io', ['foo.github.io']), false);
  assert.equal(isDomainDisabled('github.com', ['www.zhihu.com']), false);
  assert.equal(isDomainDisabled('', ['www.zhihu.com']), false);

  assert.equal(shouldSkipSelection('a', 'zh-CN'), true);
  assert.equal(shouldSkipSelection('12345', 'zh-CN'), true);
  assert.equal(shouldSkipSelection('纯中文词语', 'zh-CN'), true);
  assert.equal(shouldSkipSelection('MoE', 'zh-CN'), false);
  assert.equal(shouldSkipSelection('speculative decoding', 'zh-CN'), false);

  const selMsgs = buildSelectionPrompt('speculative decoding', 'zh-CN', 'Modern LLM serving uses speculative decoding to reduce latency.');
  assert.equal(selMsgs.length, 2);
  assert.ok(selMsgs[1].content.includes('Context: '));
  assert.ok(selMsgs[1].content.includes('Selected: speculative decoding'));
}

async function testScriptAndLocalAiHelpers() {
  const {
    shouldSkipText,
    detectScriptLangHint,
    detectFallbackScriptLang,
    normalizeAvailabilityStatus,
    resolveLocalTargetLang,
    getLocalDiagnosticsUrl,
    normalizeDownloadProgress,
    formatLocalTranslatorError,
    pickDetectedLanguage,
    splitTextForLocalTranslate,
    maskCodeTokens,
    unmaskCodeTokens,
    createThinkTagFilter,
    stripThinkTags,
    LookaheadScheduler
  } = core;

  // 1. detectScriptLangHint must NOT be hijacked by single Kana/Hangul (kaomoji, loanwords, Chinese の)
  assert.equal(detectScriptLangHint('Honestly I have no idea anymore ¯\\_(ツ)_/¯ this video is wild'), null);
  assert.equal(detectScriptLangHint('Shipping local AI translation today ¯\\_(ツ)_/¯ hope it works!'), null);
  assert.equal(detectScriptLangHint('This anime 鬼滅の刃 is genuinely awesome to watch!'), null);
  assert.equal(detectScriptLangHint('Attack on Titan Opening - 僕の戦争 Reaction & Analysis!'), null);
  assert.equal(detectScriptLangHint('BTS 방탄소년단 vocals on this live stage are unreal!'), null);
  assert.equal(detectScriptLangHint('这个视频太强了の感觉，真的超级喜欢！'), null);
  assert.equal(detectScriptLangHint('すごい！'), 'ja');
  assert.equal(detectScriptLangHint('お疲れ様'), 'ja');
  assert.equal(detectScriptLangHint('대박'), 'ko');

  // 2. detectFallbackScriptLang covers non-Latin scripts cleanly
  assert.equal(detectFallbackScriptLang('Привет, как дела?'), 'ru');
  assert.equal(detectFallbackScriptLang('مرحبا بالعالم الجميل'), 'ar');
  assert.equal(detectFallbackScriptLang('สวัสดีชาวโลก'), 'th');
  assert.equal(detectFallbackScriptLang('नमस्ते दुनिया'), 'hi');
  assert.equal(detectFallbackScriptLang('Γεια σου κόσμε'), 'el');
  assert.equal(detectFallbackScriptLang('שלום עולם'), 'he');
  assert.equal(detectFallbackScriptLang('Hello world'), 'en');

  // 3. shouldSkipText handles emojis, CJK numeric counters, short CJK/Kana/Hangul, mixed EN+ZH, and non-EN European
  assert.equal(shouldSkipText('太棒了太棒了🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉', 'zh-CN'), true);
  assert.equal(shouldSkipText('Great video! 🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥', 'en'), true);
  assert.equal(shouldSkipText('这个视频太强了の感觉，真的超级喜欢！', 'zh-CN'), true);
  assert.equal(shouldSkipText('15.3万', 'en'), true);
  assert.equal(shouldSkipText('1.2億', 'zh-CN'), true);
  assert.equal(shouldSkipText('3000回', 'zh-CN'), true);
  assert.equal(shouldSkipText('12话', 'zh-CN'), true);
  assert.equal(shouldSkipText('すごい！', 'zh-CN'), false);
  assert.equal(shouldSkipText('かわいい', 'zh-CN'), false);
  assert.equal(shouldSkipText('대박', 'zh-CN'), false);
  assert.equal(shouldSkipText('神回', 'en'), false);
  assert.equal(shouldSkipText('Watch 东京喰种 now!', 'zh-CN'), false);
  assert.equal(shouldSkipText('Fix 权限不足 bug', 'zh-CN'), false);
  assert.equal(shouldSkipText('The paper discusses 三国演义 in detail', 'zh-CN'), false);
  assert.equal(shouldSkipText('使用 Cerebras / Groq 推理 API', 'zh-CN'), true);
  assert.equal(shouldSkipText('在 React 中使用 TypeScript 开发', 'zh-CN'), true);
  assert.equal(shouldSkipText('【公式】最新映像公開 2026', 'zh-CN', { pageLang: 'ja' }), false);
  assert.equal(shouldSkipText('Bonjour tout le monde, comment allez-vous ?', 'en'), false);
  assert.equal(shouldSkipText('Das ist ein sehr gutes Video über künstliche Intelligenz.', 'en'), false);
  assert.equal(shouldSkipText('Hola amigos, muchas gracias por compartir este tutorial.', 'en'), false);

  // 4. normalizeAvailabilityStatus covers modern & legacy enums
  assert.equal(normalizeAvailabilityStatus('available'), 'available');
  assert.equal(normalizeAvailabilityStatus('readily'), 'available');
  assert.equal(normalizeAvailabilityStatus('downloading'), 'downloading');
  assert.equal(normalizeAvailabilityStatus('downloadable'), 'downloadable');
  assert.equal(normalizeAvailabilityStatus('after-download'), 'downloadable');
  assert.equal(normalizeAvailabilityStatus('unavailable'), 'unavailable');
  assert.equal(normalizeAvailabilityStatus('no'), 'unavailable');
  assert.equal(normalizeAvailabilityStatus(''), 'unavailable');

  // 5. resolveLocalTargetLang prefers 'available' over 'downloadable' and falls back zh-CN -> zh -> zh-Hans
  const mockApiAvailableZh = {
    async availability({ targetLanguage }) {
      if (targetLanguage === 'zh-CN') return 'downloadable';
      if (targetLanguage === 'zh') return 'available';
      return 'unavailable';
    }
  };
  const r1 = await resolveLocalTargetLang(mockApiAvailableZh, 'en', 'zh-CN');
  assert.deepEqual(r1, { targetLanguage: 'zh', status: 'available' });

  const mockApiOnlyZh = {
    async availability({ targetLanguage }) {
      return targetLanguage === 'zh' ? 'downloadable' : 'unavailable';
    }
  };
  const r2 = await resolveLocalTargetLang(mockApiOnlyZh, 'en', 'zh-CN');
  assert.deepEqual(r2, { targetLanguage: 'zh', status: 'downloadable' });

  // 6. pickDetectedLanguage filters 'und', *-Latn, low confidence, short 'la', and Latin-dominant 'zh-Hans'
  assert.equal(pickDetectedLanguage([{ detectedLanguage: 'und', confidence: 0.99 }], 'lmaooo frfr'), null);
  assert.equal(pickDetectedLanguage([{ detectedLanguage: 'ar-Latn', confidence: 0.85 }], 'TL;DR'), null);
  assert.equal(pickDetectedLanguage([{ detectedLanguage: 'la', confidence: 0.56 }], 'Ratio'), null);
  assert.equal(pickDetectedLanguage([{ detectedLanguage: 'fr', confidence: 0.40 }], 'short'), null);
  assert.equal(
    pickDetectedLanguage([{ detectedLanguage: 'zh-Hans', confidence: 0.85 }], 'This famous restaurant 北京烤鸭 is genuinely awesome!'),
    null
  );
  assert.equal(pickDetectedLanguage([{ detectedLanguage: 'fr-FR', confidence: 0.92 }], 'Bonjour tout le monde'), 'fr');
  assert.equal(pickDetectedLanguage([{ detectedLanguage: 'zh-Hans', confidence: 0.95 }], '这是一段中文句子'), 'zh');

  // 7. normalizeDownloadProgress handles both 0..1 ratio and byte totals
  assert.equal(normalizeDownloadProgress({ loaded: 0.42, total: 1 }), 42);
  assert.equal(normalizeDownloadProgress({ loaded: 0.55 }), 55);
  assert.equal(normalizeDownloadProgress({ loaded: 5242880, total: 10485760 }), 50);
  assert.equal(normalizeDownloadProgress({ loaded: 99999999, total: 10485760 }), 100);

  // 8. Diagnostics URL and error formatting differentiate Chrome vs Edge and Permissions Policy
  assert.equal(getLocalDiagnosticsUrl('Mozilla/5.0 Chrome/158.0.0.0 Safari/537.36'), 'chrome://on-device-translation-internals');
  assert.equal(getLocalDiagnosticsUrl('Mozilla/5.0 Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0'), 'edge://on-device-translation-internals');
  assert.ok(
    formatLocalTranslatorError(new Error('Other generic failures occurred.'), 'en', 'zh', 'Chrome/158.0.0.0')
      .includes('chrome://on-device-translation-internals')
  );
  assert.ok(
    formatLocalTranslatorError(new Error('Other generic failures occurred.'), 'en', 'zh', 'Edg/158.0.0.0')
      .includes('edge://on-device-translation-internals')
  );
  assert.ok(
    formatLocalTranslatorError(new Error('Blocked by Permissions Policy'), 'en', 'zh', 'Chrome/158.0.0.0')
      .includes('跨域内嵌页面')
  );

  // 9. splitTextForLocalTranslate chunks long text safely
  const longPara = Array.from({ length: 40 }, (_, i) => `Sentence number ${i + 1} is part of a very long technical paragraph.`).join(' ');
  const chunks = splitTextForLocalTranslate(longPara, 500);
  assert.ok(chunks.length >= 4);
  for (const c of chunks) {
    assert.ok(c.length <= 500);
  }

  // 10. maskCodeTokens / unmaskCodeTokens preserve inline code identifiers cleanly
  const { maskedText, entries } = maskCodeTokens(
    'Call console.error and console.warn inside hook.js when debugging.',
    ['console.error', 'console.warn', 'hook.js']
  );
  assert.equal(entries.length, 3);
  assert.ok(!maskedText.includes('console.error'));
  assert.ok(!maskedText.includes('hook.js'));
  // Simulate NMT lowercasing and inserting spaces inside placeholders (e.g. "FTCODE 0 Z", "FT CODE 1 Z")
  const simulatedNmt = maskedText
    .replace('FTCODE0Z', 'ft code 0 z')
    .replace('FTCODE1Z', 'FTCODE 1 Z')
    .replace('FTCODE2Z', 'FTCODE2 Z')
    .replace('Call', '调用')
    .replace('when debugging.', '进行调试。');
  const unmasked = unmaskCodeTokens(simulatedNmt, entries);
  assert.ok(unmasked.includes('console.error'));
  assert.ok(unmasked.includes('console.warn'));
  assert.ok(unmasked.includes('hook.js'));

  // 11. createThinkTagFilter strips <think>...</think> even when split arbitrarily across SSE chunks
  const f1 = createThinkTagFilter();
  const sseChunks = ['<th', 'ink>Let me analyze', ' this carefully.</th', 'ink>\n\n  你好，', '世界！'];
  let streamed = '';
  for (const ch of sseChunks) {
    streamed += f1.push(ch);
  }
  streamed += f1.flush();
  assert.equal(streamed, '你好，世界！');

  // Normal angle brackets pass through intact
  const f2 = createThinkTagFilter();
  assert.equal(f2.push('if x < y and a <') + f2.push(' b then ok') + f2.flush(), 'if x < y and a < b then ok');

  // Unclosed <think> block is dropped on flush
  const f3 = createThinkTagFilter();
  assert.equal(f3.push('Prefix <THINK>secret reasoning') + f3.flush(), 'Prefix ');

  // stripThinkTags helper handles non-streaming responses
  assert.equal(stripThinkTags('<think>step 1\nstep 2</think>\n\n最终译文'), '最终译文');

  // 12. New DEFAULT_SETTINGS fields
  assert.equal(core.DEFAULT_SETTINGS.provider, 'chrome_local');
  assert.equal(core.DEFAULT_SETTINGS.boxStyle, 'card');
  assert.equal(core.DEFAULT_SETTINGS.hudPosition, 'bottom_right');

  // 13. LookaheadScheduler.cancelAllInFlight cancels pending jobs without wiping cache
  let cancelledCount = 0;
  const s = new LookaheadScheduler({
    getSettings: () => ({ provider: 'chrome_local', targetLang: 'zh-CN', lookaheadCount: 1, maxConcurrentPrefetch: 1 }),
    transport: () => () => { cancelledCount += 1; }
  });
  s.requestFocus({ text: 'Pending paragraph one for SPA navigation.' }, [{ text: 'Pending paragraph two for SPA.' }], {});
  assert.equal(s.inFlight.size, 2);
  s.cancelAllInFlight();
  assert.equal(s.inFlight.size, 0);
  assert.equal(cancelledCount, 2);
}

(async () => {
  testShouldSkipText();
  testParseSSELines();
  testBuildTranslationPrompt();
  testSchedulerLookaheadAndConcurrency();
  testSchedulerEdgeCases();
  testSchedulerPersistenceAndTokenStats();
  testDomainAndSelectionHelpers();
  await testScriptAndLocalAiHelpers();
  console.log('All FocusFlow core tests passed!');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
