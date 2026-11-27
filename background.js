/* global importScripts, chrome, FocusFlowCore */
importScripts('core.js');

(function () {
  'use strict';

  // Runtime denylist of hosts that reject stream_options (HTTP 400/422); all other OpenAI-compat hosts send include_usage by default
  const noStreamUsageHosts = new Set();

  const warmedOrigins = new Map();

  // Cross-tab persistent LRU cache backed by Extension-origin IndexedDB + hot RAM mirror
  const globalCache = (function createGlobalCache() {
    const DB_NAME = 'focusflow_global_cache_v1';
    const STORE_NAME = 'entries';
    const MAX_HOT = 1500;
    const MAX_DB_ENTRIES = 5000;
    const PRUNE_HIGH_WATER = 5200;

    const hotMap = new Map();
    let dbPromise = null;
    let writesSincePrune = 0;

    function touchHot(key, text) {
      if (hotMap.has(key)) hotMap.delete(key);
      hotMap.set(key, text);
      if (hotMap.size > MAX_HOT) {
        const oldestKey = hotMap.keys().next().value;
        hotMap.delete(oldestKey);
      }
    }

    function openDb() {
      if (typeof indexedDB === 'undefined') return Promise.resolve(null);
      if (dbPromise) return dbPromise;
      dbPromise = new Promise((resolve) => {
        try {
          const req = indexedDB.open(DB_NAME, 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
              const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
              store.createIndex('updatedAt', 'updatedAt', { unique: false });
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
        } catch (_err) {
          resolve(null);
        }
      });
      return dbPromise;
    }

    async function pruneIfNeeded(db) {
      if (!db) return;
      try {
        const count = await new Promise((resolve) => {
          const tx = db.transaction(STORE_NAME, 'readonly');
          const req = tx.objectStore(STORE_NAME).count();
          req.onsuccess = () => resolve(req.result || 0);
          req.onerror = () => resolve(0);
        });
        if (count <= PRUNE_HIGH_WATER) return;
        const toDelete = count - MAX_DB_ENTRIES;
        await new Promise((resolve) => {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          const idx = tx.objectStore(STORE_NAME).index('updatedAt');
          let removed = 0;
          const cursorReq = idx.openCursor();
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (!cursor || removed >= toDelete) {
              resolve();
              return;
            }
            hotMap.delete(cursor.primaryKey);
            cursor.delete();
            removed += 1;
            cursor.continue();
          };
          cursorReq.onerror = () => resolve();
        });
      } catch (_err) {
        // Ignore prune errors
      }
    }

    return {
      async get(key) {
        if (!key) return null;
        if (hotMap.has(key)) {
          const txt = hotMap.get(key);
          touchHot(key, txt);
          return { text: txt };
        }
        const db = await openDb();
        if (!db) return null;
        return new Promise((resolve) => {
          try {
            const tx = db.transaction(STORE_NAME, 'readonly');
            const req = tx.objectStore(STORE_NAME).get(key);
            req.onsuccess = () => {
              const rec = req.result;
              if (rec && typeof rec.text === 'string' && rec.text.length > 0) {
                touchHot(key, rec.text);
                // Refresh LRU timestamp asynchronously
                try {
                  const wtx = db.transaction(STORE_NAME, 'readwrite');
                  wtx.objectStore(STORE_NAME).put({ key, text: rec.text, updatedAt: Date.now() });
                } catch (_e) {}
                resolve({ text: rec.text });
              } else {
                resolve(null);
              }
            };
            req.onerror = () => resolve(null);
          } catch (_err) {
            resolve(null);
          }
        });
      },

      async set(key, text) {
        if (!key || !text) return;
        touchHot(key, text);
        const db = await openDb();
        if (!db) return;
        try {
          await new Promise((resolve) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).put({ key, text, updatedAt: Date.now() });
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
          });
          writesSincePrune += 1;
          if (writesSincePrune >= 200) {
            writesSincePrune = 0;
            pruneIfNeeded(db);
          }
        } catch (_err) {
          // Ignore write errors
        }
      },

      async remove(key) {
        if (!key) return;
        hotMap.delete(key);
        const db = await openDb();
        if (!db) return;
        try {
          await new Promise((resolve) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).delete(key);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
          });
        } catch (_err) {
          // Ignore
        }
      },

      async clear() {
        hotMap.clear();
        const db = await openDb();
        if (!db) return;
        try {
          await new Promise((resolve) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).clear();
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
          });
        } catch (_err) {
          // Ignore
        }
      },

      async count() {
        const db = await openDb();
        if (!db) return hotMap.size;
        return new Promise((resolve) => {
          try {
            const tx = db.transaction(STORE_NAME, 'readonly');
            const req = tx.objectStore(STORE_NAME).count();
            req.onsuccess = () => resolve(req.result || 0);
            req.onerror = () => resolve(hotMap.size);
          } catch (_err) {
            resolve(hotMap.size);
          }
        });
      }
    };
  })();

  function warmupOrigin(apiUrl) {
    if (!apiUrl) return;
    let origin = '';
    try {
      const u = new URL(apiUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
      origin = u.origin;
    } catch (_err) {
      return;
    }
    const now = Date.now();
    const prev = warmedOrigins.get(origin) || 0;
    if (now - prev < 45000) return;
    warmedOrigins.set(origin, now);

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    fetch(origin, { method: 'HEAD', mode: 'no-cors', signal: ctrl.signal })
      .catch(() => {})
      .finally(() => clearTimeout(timer));
  }

  function getHostKey(urlStr) {
    try {
      const u = new URL(urlStr);
      return u.host.toLowerCase();
    } catch (_err) {
      return '';
    }
  }

  function shouldSendStreamUsage(urlStr) {
    const host = getHostKey(urlStr);
    if (!host) return false;
    return !noStreamUsageHosts.has(host);
  }

  function isLocalUrl(urlStr) {
    try {
      const u = new URL(urlStr);
      return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1';
    } catch (_err) {
      return false;
    }
  }

  function mapHttpError(status, detail, apiUrl) {
    if (status === 403 && isLocalUrl(apiUrl)) {
      return `本地 Ollama 拒绝访问 (403)：请设置环境变量 OLLAMA_ORIGINS=* 后重启 Ollama。`;
    }
    if (status === 401 || status === 403) {
      return `鉴权失败 (${status})：请检查 API Key 是否正确或余额是否充足。`;
    }
    if (status === 404) {
      return `接口地址或模型不存在 (404)：请检查 API URL 与模型名称。`;
    }
    if (status === 429) {
      return `请求过于频繁或触发限流 (429)：请稍后重试或调小预翻并发数。`;
    }
    const snippet = detail ? ` - ${String(detail).slice(0, 120)}` : '';
    return `接口返回错误 (${status})${snippet}`;
  }

  async function translateWithOpenAICompat(text, prevContext, settings, signal, onDelta, mode) {
    const apiUrl = (settings.apiUrl || '').trim();
    const model = (settings.model || '').trim();
    const apiKey = (settings.apiKey || '').trim();

    if (!apiUrl) {
      throw new Error('请先在插件弹窗中填写 API URL。');
    }
    if (!model) {
      throw new Error('请先在插件弹窗中填写模型名称 (Model)。');
    }
    const local = isLocalUrl(apiUrl);
    if (!local && !apiKey) {
      throw new Error('请先在插件弹窗中填写 API Key（或切换至「端侧本地」/ Ollama 本地）。');
    }

    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const messages = mode === 'selection'
      ? FocusFlowCore.buildSelectionPrompt(text, settings.targetLang, prevContext)
      : FocusFlowCore.buildTranslationPrompt(
          text,
          settings.targetLang,
          prevContext,
          Boolean(settings.includeContext)
        );
    const bodyPayload = {
      model,
      messages,
      temperature: 0.2,
      stream: true
    };
    const hostKey = getHostKey(apiUrl);
    let sentStreamOptions = false;
    if (shouldSendStreamUsage(apiUrl)) {
      bodyPayload.stream_options = { include_usage: true };
      sentStreamOptions = true;
    }

    async function doFetch(payload) {
      try {
        return await fetch(apiUrl, {
          method: 'POST',
          headers,
          signal,
          body: JSON.stringify(payload)
        });
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        if (local) {
          throw new Error('无法连接本地 Ollama，请确认 Ollama 已启动并设置了 OLLAMA_ORIGINS=*。');
        }
        throw new Error(`网络请求失败：${err && err.message ? err.message : '请检查网络或 API 地址'}`);
      }
    }

    let res = await doFetch(bodyPayload);

    // Auto-fallback if relay/server rejects stream_options with HTTP 400/422
    if (!res.ok && sentStreamOptions && (res.status === 400 || res.status === 422)) {
      if (hostKey) {
        noStreamUsageHosts.add(hostKey);
      }
      const fallbackPayload = {
        model,
        messages,
        temperature: 0.2,
        stream: true
      };
      res = await doFetch(fallbackPayload);
    }

    if (!res.ok) {
      let detail = '';
      try {
        detail = await res.text();
      } catch (_e) {
        detail = '';
      }
      throw new Error(mapHttpError(res.status, detail, apiUrl));
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('application/json') && res.body && res.body.getReader) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      const thinkFilter = FocusFlowCore.createThinkTagFilter();
      let sseBuffer = '';
      let rawBuffer = '';
      let fullText = '';
      let sawSSEDelta = false;
      let lastUsage = null;

      const emitFiltered = (piece) => {
        if (!piece) return;
        fullText += piece;
        if (typeof onDelta === 'function') {
          onDelta(piece);
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        const decoded = decoder.decode(value, { stream: true });
        sseBuffer += decoded;
        if (!sawSSEDelta && rawBuffer.length < 65536) {
          rawBuffer += decoded;
        }
        const parsed = FocusFlowCore.parseSSELines(sseBuffer);
        sseBuffer = parsed.remaining;
        if (parsed.usage) {
          lastUsage = parsed.usage;
        }
        for (let i = 0; i < parsed.deltas.length; i++) {
          const d = parsed.deltas[i];
          sawSSEDelta = true;
          emitFiltered(thinkFilter.push(d));
        }
        if (parsed.done) break;
      }

      const tailDecoded = decoder.decode();
      sseBuffer += tailDecoded;
      if (!sawSSEDelta && rawBuffer.length < 65536) {
        rawBuffer += tailDecoded;
      }
      if (sseBuffer.trim()) {
        const tail = FocusFlowCore.parseSSELines(`${sseBuffer}\n`);
        if (tail.usage) {
          lastUsage = tail.usage;
        }
        for (let i = 0; i < tail.deltas.length; i++) {
          const d = tail.deltas[i];
          sawSSEDelta = true;
          emitFiltered(thinkFilter.push(d));
        }
      }

      emitFiltered(thinkFilter.flush());

      if (!sawSSEDelta && rawBuffer.trim().startsWith('{')) {
        try {
          const json = JSON.parse(rawBuffer);
          const content = json &&
            Array.isArray(json.choices) &&
            json.choices[0] &&
            json.choices[0].message &&
            json.choices[0].message.content;
          if (typeof content === 'string') {
            const trimmed = FocusFlowCore.stripThinkTags(content);
            if (trimmed && typeof onDelta === 'function') {
              onDelta(trimmed);
            }
            return { text: trimmed, usage: json.usage || null };
          }
        } catch (_err) {
          // Fall through to fullText
        }
      }

      return { text: fullText.trim(), usage: lastUsage };
    }

    // Fallback for non-streaming JSON response
    const json = await res.json();
    const content = json &&
      Array.isArray(json.choices) &&
      json.choices[0] &&
      json.choices[0].message &&
      json.choices[0].message.content;

    if (typeof content !== 'string') {
      throw new Error('接口返回格式不兼容 OpenAI 标准格式。');
    }
    const trimmed = FocusFlowCore.stripThinkTags(content);
    if (trimmed && typeof onDelta === 'function') {
      onDelta(trimmed);
    }
    return { text: trimmed, usage: json.usage || null };
  }

  async function executeTranslation(text, prevContext, settings, signal, onDelta, mode) {
    const provider = settings.provider || FocusFlowCore.DEFAULT_SETTINGS.provider;
    if (provider === 'openai_compat') {
      return translateWithOpenAICompat(text, prevContext, settings, signal, onDelta, mode);
    }
    throw new Error(`不支持由后台处理的翻译引擎：${provider}（请在弹窗切换至「端侧本地」或「AI 极速接口」）。`);
  }

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'focusflow-stream') return;

    const activeRequests = new Map();
    let disconnected = false;

    function safePost(msg) {
      if (disconnected) return;
      try {
        port.postMessage(msg);
      } catch (_err) {
        disconnected = true;
      }
    }

    port.onDisconnect.addListener(() => {
      disconnected = true;
      for (const req of activeRequests.values()) {
        clearTimeout(req.timer);
        req.controller.abort();
      }
      activeRequests.clear();
    });

    port.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'WARMUP' && msg.apiUrl) {
        warmupOrigin(msg.apiUrl);
        return;
      }

      if (msg.type === 'CACHE_DELETE' && msg.cacheKey) {
        globalCache.remove(String(msg.cacheKey));
        return;
      }

      if (msg.type === 'CACHE_GET' && msg.requestId && msg.cacheKey) {
        globalCache.get(String(msg.cacheKey)).then((hit) => {
          safePost({
            type: 'CACHE_RESULT',
            requestId: msg.requestId,
            text: hit && typeof hit.text === 'string' ? hit.text : null
          });
        }).catch(() => {
          safePost({
            type: 'CACHE_RESULT',
            requestId: msg.requestId,
            text: null
          });
        });
        return;
      }

      if (msg.type === 'CACHE_SET' && msg.cacheKey && typeof msg.text === 'string' && msg.text.length > 0) {
        globalCache.set(String(msg.cacheKey), msg.text);
        return;
      }

      if (msg.type === 'ABORT' && msg.requestId) {
        const req = activeRequests.get(msg.requestId);
        if (req) {
          clearTimeout(req.timer);
          req.controller.abort();
          activeRequests.delete(msg.requestId);
        }
        return;
      }

      if (msg.type === 'TRANSLATE' && msg.requestId) {
        const requestId = msg.requestId;
        const reqSettings = msg.settings || FocusFlowCore.DEFAULT_SETTINGS;
        const mode = msg.mode || 'paragraph';
        const cacheKey = mode === 'paragraph' && msg.cacheKey ? String(msg.cacheKey) : '';
        const controller = new AbortController();
        const timeoutMs = 25000;
        const reqState = {
          controller,
          timedOut: false,
          timer: null
        };

        reqState.timer = setTimeout(() => {
          reqState.timedOut = true;
          controller.abort();
        }, timeoutMs);

        activeRequests.set(requestId, reqState);
        const startedAt = Date.now();

        (async () => {
          if (cacheKey && !msg.force) {
            const hit = await globalCache.get(cacheKey);
            if (controller.signal.aborted) return;
            if (hit && hit.text) {
              clearTimeout(reqState.timer);
              activeRequests.delete(requestId);
              safePost({
                type: 'DONE',
                requestId,
                fullText: hit.text,
                usage: null,
                globalCacheHit: true,
                elapsedMs: Math.max(1, Date.now() - startedAt)
              });
              return;
            }
          }

          const result = await executeTranslation(
            msg.text || '',
            msg.prevContext || '',
            reqSettings,
            controller.signal,
            (delta) => {
              safePost({ type: 'DELTA', requestId, delta });
            },
            mode
          );

          clearTimeout(reqState.timer);
          activeRequests.delete(requestId);
          const fullText = result && typeof result.text === 'string' ? result.text : '';
          if (cacheKey && fullText) {
            globalCache.set(cacheKey, fullText);
          }
          safePost({
            type: 'DONE',
            requestId,
            fullText,
            usage: result ? (result.usage || null) : null,
            globalCacheHit: false,
            elapsedMs: Math.max(1, Date.now() - startedAt)
          });
        })().catch((err) => {
          clearTimeout(reqState.timer);
          activeRequests.delete(requestId);
          if (reqState.timedOut) {
            safePost({
              type: 'ERROR',
              requestId,
              error: 'AI 接口响应超时 (25s)，请检查网络、API 地址或模型服务状态。'
            });
            return;
          }
          if (err && err.name === 'AbortError') return;
          safePost({
            type: 'ERROR',
            requestId,
            error: err && err.message ? err.message : '翻译请求失败'
          });
        });
      }
    });
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return false;

    if (msg.type === 'GET_TAB_HOST') {
      let hostname = '';
      const tabUrl = sender && sender.tab && sender.tab.url ? String(sender.tab.url) : '';
      if (tabUrl) {
        try {
          const parsed = new URL(tabUrl);
          if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            hostname = parsed.hostname.toLowerCase();
          }
        } catch (_err) {}
      }
      sendResponse({ ok: true, hostname });
      return false;
    }

    if (msg.type === 'CACHE_GET' && msg.cacheKey) {
      globalCache.get(String(msg.cacheKey)).then((hit) => {
        sendResponse({ ok: true, text: hit && typeof hit.text === 'string' ? hit.text : null });
      }).catch(() => {
        sendResponse({ ok: false, text: null });
      });
      return true;
    }

    if (msg.type === 'CACHE_SET' && msg.cacheKey && typeof msg.text === 'string' && msg.text.length > 0) {
      globalCache.set(String(msg.cacheKey), msg.text).then(() => {
        sendResponse({ ok: true });
      }).catch(() => {
        sendResponse({ ok: false });
      });
      return true;
    }

    if (msg.type === 'CACHE_STATS') {
      globalCache.count().then((count) => {
        sendResponse({ ok: true, count });
      });
      return true;
    }

    if (msg.type === 'CACHE_CLEAR') {
      globalCache.clear().then(() => {
        if (chrome.tabs && typeof chrome.tabs.query === 'function') {
          try {
            chrome.tabs.query({}, (tabs) => {
              if (!Array.isArray(tabs)) return;
              for (let i = 0; i < tabs.length; i++) {
                const tabId = tabs[i] && tabs[i].id;
                if (typeof tabId !== 'number') continue;
                try {
                  const res = chrome.tabs.sendMessage(tabId, { type: 'CACHE_CLEARED' });
                  if (res && typeof res.catch === 'function') res.catch(() => {});
                } catch (_e) {}
              }
            });
          } catch (_err) {}
        }
        sendResponse({ ok: true });
      });
      return true;
    }

    if (msg.type !== 'TEST_CONNECTION') return false;

    const settings = Object.assign({}, FocusFlowCore.DEFAULT_SETTINGS, msg.settings || {});
    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const sampleText = settings.targetLang === 'en'
      ? '你好！指译 Pointra 已准备就绪。'
      : 'Hello! Pointra pre-translation is working smoothly.';

    executeTranslation(
      sampleText,
      '',
      settings,
      controller.signal,
      null
    )
      .then((result) => {
        clearTimeout(timer);
        sendResponse({
          ok: true,
          translation: result && typeof result.text === 'string' ? result.text : '',
          usage: result ? (result.usage || null) : null,
          elapsedMs: Math.max(1, Date.now() - startedAt)
        });
      })
      .catch((err) => {
        clearTimeout(timer);
        const errorMsg = err && err.name === 'AbortError'
          ? '连接超时 (15s)，请检查网络或 API 地址。'
          : (err && err.message ? err.message : '测试失败');
        sendResponse({
          ok: false,
          error: errorMsg
        });
      });

    return true;
  });
})();
