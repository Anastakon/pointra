(function (root, factory) {
  const exported = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
  if (root) {
    root.FocusFlowCore = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_SETTINGS = {
    enabled: true,
    provider: 'chrome_local', // 'chrome_local' | 'openai_compat'
    preset: 'deepseek',
    apiUrl: 'https://api.deepseek.com/v1/chat/completions',
    apiKey: '',
    model: 'deepseek-flash',
    presetConfigs: {},
    triggerMode: 'hover', // 'hover' | 'alt_hover' | 'shift_hover' | 'ctrl_hover'
    hoverDelayMs: 260,
    lookaheadCount: 1,
    displayMode: 'persist', // 'persist' | 'focus_only' | 'popover'
    boxStyle: 'card', // 'card' | 'minimal'
    hudPosition: 'bottom_right', // 'bottom_right' | 'bottom_left' | 'hidden'
    targetLang: 'zh-CN', // 'zh-CN' | 'zh-TW' | 'en' | 'ja'
    includeContext: false,
    hybridLocalDraft: true,
    shadowPrefetch: true,
    enableSelectionExplain: true,
    disabledDomains: [],
    showMetrics: true,
    maxConcurrentPrefetch: 2
  };

  const PROVIDER_PRESETS = {
    deepseek: {
      label: 'DeepSeek Flash',
      apiUrl: 'https://api.deepseek.com/v1/chat/completions',
      model: 'deepseek-flash',
      needsKey: true
    },
    qwen: {
      label: '通义千问',
      apiUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
      model: 'qwen-turbo',
      needsKey: true
    },
    groq: {
      label: 'Groq 极速',
      apiUrl: 'https://api.groq.com/openai/v1/chat/completions',
      model: 'llama-3.3-70b-versatile',
      needsKey: true
    },
    cerebras: {
      label: 'Cerebras 极速',
      apiUrl: 'https://api.cerebras.ai/v1/chat/completions',
      model: 'llama3.3-70b',
      needsKey: true
    },
    ollama: {
      label: 'Ollama 本地',
      apiUrl: 'http://localhost:11434/v1/chat/completions',
      model: 'qwen2.5:7b',
      needsKey: false
    },
    custom: {
      label: '自定义兼容接口',
      apiUrl: '',
      model: '',
      needsKey: true
    }
  };

  const TARGET_LANG_LABELS = {
    'zh-CN': '简体中文',
    'zh-TW': '繁體中文',
    en: 'English',
    ja: '日本語'
  };

  function normalizeText(text) {
    if (typeof text !== 'string') return '';
    return text.replace(/\s+/g, ' ').trim();
  }

  function hashText(text) {
    const str = String(text || '');
    let hash = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  const EMOJI_AND_SYMBOL_RE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2300}-\u{23FF}\u{2B00}-\u{2BFF}\u{FE00}-\u{FE0F}\u{200D}\u{20E3}\u{E0020}-\u{E007F}]/gu;
  const LETTERS_STRIP_RE = /[\s\d.,:;!?'"`~@#$%^&*()\-_=+[\]{}|\\/<>·—–…「」『』【】（）《》，。！？、；：¯\u200B-\u200F\uFEFF]/g;
  const CJK_NUMERIC_COUNTER_RE = /^[\d,]+(?:\.\d+)?\s*(?:[万亿億千百回件人赞评次秒分时天周月年条集话章播放观看点赞收藏转发评论回复]+|[kKmMbB]\+?)\s*$/u;
  const NON_EN_DIACRITIC_RE = /[À-ÖØ-öø-ÿĀ-ž]/;
  const NON_EN_WORD_RE = /\b(?:bonjour|merci|avec|pour|dans|vous|nous|très|être|une|des|les|c'est|aujourd'hui|comment|allez|der|die|das|und|nicht|ist|ein|eine|mit|für|ich|wir|über|sehr|hola|gracias|para|con|los|las|que|por|pero|como|está|amigos|este|sono|ciao|questo|della|nella|não|você|muito|obrigado)\b/i;

  function stripEmojis(text) {
    return String(text || '').replace(EMOJI_AND_SYMBOL_RE, '').replace(/[\uD800-\uDFFF]/g, '');
  }

  function extractLettersOnly(text) {
    return stripEmojis(text).replace(LETTERS_STRIP_RE, '');
  }

  function shouldSkipText(text, targetLang, options) {
    const clean = normalizeText(text);
    if (!clean) return true;

    const noEmoji = normalizeText(stripEmojis(clean));
    if (!noEmoji) return true;

    // Pure numbers, dates, or punctuation/symbols
    if (/^[\d\s.,:%+\-*/=<>()[\]{}|\\'"`~!@#$^&?_]+$/.test(noEmoji)) {
      return true;
    }

    // CJK/numeric counters like "15.3万", "1.2億", "3000回", "10.5k+"
    if (CJK_NUMERIC_COUNTER_RE.test(noEmoji)) {
      return true;
    }

    // Pure URL or email
    if (/^(https?:\/\/\S+|www\.\S+|[\w.+-]+@[\w-]+\.[\w.-]+)$/i.test(noEmoji)) {
      return true;
    }

    // Strip emojis, whitespace, digits, and symbols to analyze script ratios
    const lettersOnly = extractLettersOnly(clean);
    if (!lettersOnly) return true;

    const cjkMatches = lettersOnly.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || [];
    const kanaMatches = lettersOnly.match(/[\u3040-\u309f\u30a0-\u30ff]/g) || [];
    const hangulMatches = lettersOnly.match(/[\uac00-\ud7af\u1100-\u11ff]/g) || [];
    const latinMatches = lettersOnly.match(/[A-Za-z\u00C0-\u024F]/g) || [];

    const hasEastAsian = cjkMatches.length > 0 || kanaMatches.length > 0 || hangulMatches.length > 0;
    // Allow short CJK/Kana/Hangul expressions (>= 2 chars like "すごい！", "神回", "대박")
    // while keeping >= 5 chars threshold for Latin/other scripts to avoid UI labels
    if (hasEastAsian) {
      if (lettersOnly.length < 2) return true;
    } else {
      if (noEmoji.length < 5) return true;
    }

    const total = lettersOnly.length;
    const cjkRatio = cjkMatches.length / total;
    const kanaRatio = kanaMatches.length / total;
    const latinRatio = latinMatches.length / total;
    const pageLang = options && options.pageLang ? String(options.pageLang).toLowerCase() : '';
    const isJaPage = pageLang.startsWith('ja');

    if (targetLang === 'zh-CN' || targetLang === 'zh-TW') {
      if (!isJaPage && hangulMatches.length === 0) {
        const negligibleKana = kanaMatches.length === 0 || (kanaMatches.length === 1 && cjkMatches.length >= 6 && kanaRatio < 0.1);
        if (negligibleKana) {
          const cjkRuns = (noEmoji.match(/[\u4e00-\u9fff\u3400-\u4dbf]+/g) || []).length;
          if (cjkMatches.length >= 5 && cjkRatio >= 0.22) {
            return true;
          }
          if (cjkRuns >= 2 && cjkMatches.length >= 4 && cjkRatio >= 0.20) {
            return true;
          }
          if (cjkMatches.length >= 4 && latinMatches.length === 0 && cjkRatio >= 0.7) {
            return true;
          }
        }
      }
      return false;
    }

    if (targetLang === 'en') {
      if (latinRatio > 0.75 && cjkMatches.length === 0 && kanaMatches.length === 0 && hangulMatches.length === 0) {
        // Do not skip non-English European languages (French/German/Spanish/Portuguese/Italian/etc.)
        if (NON_EN_DIACRITIC_RE.test(noEmoji) || NON_EN_WORD_RE.test(noEmoji)) {
          return false;
        }
        return true;
      }
      return false;
    }

    if (targetLang === 'ja') {
      if (kanaRatio > 0.2) {
        return true;
      }
      return false;
    }

    return false;
  }

  function estimateTokens(text) {
    const str = String(text || '');
    if (!str) return 0;
    const cjkMatches = str.match(/[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u309f\u30a0-\u30ff]/g);
    const cjk = cjkMatches ? cjkMatches.length : 0;
    const other = str.length - cjk;
    return Math.max(1, Math.ceil(cjk * 1.15 + other / 4));
  }

  const INLINE_FORMATTING_TAGS = new Set([
    'SPAN', 'A', 'STRONG', 'B', 'EM', 'I', 'U', 'S',
    'MARK', 'SMALL', 'SUB', 'SUP', 'CODE', 'ABBR', 'TIME', 'CITE', 'Q', 'BR', 'WBR'
  ]);

  const STRUCTURAL_BLOCK_TAGS = new Set([
    'P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'LI', 'BLOCKQUOTE', 'ARTICLE', 'SECTION', 'MAIN', 'ASIDE',
    'UL', 'OL', 'DL', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH',
    'FORM', 'NAV', 'HEADER', 'FOOTER', 'FIGURE', 'DETAILS', 'SUMMARY', 'PRE'
  ]);

  function isInlineFormattingTag(tagName) {
    return INLINE_FORMATTING_TAGS.has(String(tagName || '').toUpperCase());
  }

  function isBlockOrCustomTag(tagName) {
    const upper = String(tagName || '').toUpperCase();
    if (!upper) return false;
    return STRUCTURAL_BLOCK_TAGS.has(upper) || upper.includes('-');
  }

  function isSameBaseLang(langA, langB) {
    if (!langA || !langB) return false;
    const baseA = String(langA).toLowerCase().trim().split('-')[0];
    const baseB = String(langB).toLowerCase().trim().split('-')[0];
    return Boolean(baseA) && baseA === baseB;
  }

  function detectScriptLangHint(text) {
    const lettersOnly = extractLettersOnly(text);
    if (!lettersOnly) return null;

    const total = lettersOnly.length;
    const kanaCount = (lettersOnly.match(/[\u3040-\u309f\u30a0-\u30ff]/g) || []).length;
    const hangulCount = (lettersOnly.match(/[\uac00-\ud7af\u1100-\u11ff]/g) || []).length;
    const cjkCount = (lettersOnly.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
    const latinCount = (lettersOnly.match(/[A-Za-z\u00C0-\u024F]/g) || []).length;
    const latinRatio = latinCount / total;

    // Require meaningful Kana presence so a single ツ in ¯\_(ツ)_/¯ or の in an English/Chinese sentence never hijacks detection
    if (kanaCount >= 2) {
      const kanaRatio = kanaCount / total;
      if (kanaRatio >= 0.15) return 'ja';
      if (latinRatio < 0.35 && (cjkCount + kanaCount) / total >= 0.5) return 'ja';
    }

    // Require meaningful Hangul presence so a short K-pop name inside an English sentence defers to LanguageDetector
    if (hangulCount >= 2) {
      const hangulRatio = hangulCount / total;
      if (hangulRatio >= 0.2 || (latinRatio < 0.35 && hangulRatio >= 0.15)) return 'ko';
    }

    return null;
  }

  function detectFallbackScriptLang(text) {
    const hint = detectScriptLangHint(text);
    if (hint) return hint;
    const lettersOnly = extractLettersOnly(text);
    if (!lettersOnly) return 'en';
    const total = lettersOnly.length;
    const checks = [
      [/[\u4e00-\u9fff\u3400-\u4dbf]/g, 'zh', 0.35],
      [/[\u0400-\u04ff]/g, 'ru', 0.35],
      [/[\u0600-\u06ff]/g, 'ar', 0.35],
      [/[\u0e00-\u0e7f]/g, 'th', 0.35],
      [/[\u0900-\u097f]/g, 'hi', 0.35],
      [/[\u0370-\u03ff]/g, 'el', 0.35],
      [/[\u0590-\u05ff]/g, 'he', 0.35]
    ];
    for (let i = 0; i < checks.length; i++) {
      const [re, lang, minRatio] = checks[i];
      const count = (lettersOnly.match(re) || []).length;
      if (count > 0 && count / total >= minRatio) {
        return lang;
      }
    }
    return 'en';
  }

  function normalizeAvailabilityStatus(raw) {
    const val = String(raw || '').toLowerCase().trim();
    if (val === 'available' || val === 'readily') return 'available';
    if (val === 'downloading') return 'downloading';
    if (val === 'downloadable' || val === 'after-download') return 'downloadable';
    if (val === 'unavailable' || val === 'no' || !val) return 'unavailable';
    return 'unavailable';
  }

  function getLocalTargetCandidates(targetLang) {
    const preferred = targetLang || 'zh-CN';
    if (preferred === 'zh-CN') return ['zh-CN', 'zh', 'zh-Hans'];
    if (preferred === 'zh-TW') return ['zh-TW', 'zh-Hant', 'zh'];
    return [preferred];
  }

  async function resolveLocalTargetLang(translatorApi, sourceLanguage, targetLang) {
    const preferred = targetLang || 'zh-CN';
    if (!translatorApi || typeof translatorApi.availability !== 'function') {
      return { targetLanguage: preferred, status: 'available' };
    }
    const candidates = getLocalTargetCandidates(preferred);
    const priority = { available: 3, downloading: 2, downloadable: 1, unavailable: 0 };
    let bestTarget = preferred;
    let bestStatus = 'unavailable';

    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i];
      try {
        const raw = await translatorApi.availability({
          sourceLanguage,
          targetLanguage: cand
        });
        const norm = normalizeAvailabilityStatus(raw);
        if (norm === 'available') {
          return { targetLanguage: cand, status: 'available' };
        }
        if (priority[norm] > priority[bestStatus]) {
          bestTarget = cand;
          bestStatus = norm;
        }
      } catch (_err) {
        // Try next candidate
      }
    }
    return { targetLanguage: bestTarget, status: bestStatus };
  }

  function getLocalDiagnosticsUrl(userAgent) {
    const ua = String(userAgent || (typeof navigator !== 'undefined' ? navigator.userAgent : '') || '');
    return /Edg\//i.test(ua)
      ? 'edge://on-device-translation-internals'
      : 'chrome://on-device-translation-internals';
  }

  function normalizeDownloadProgress(event) {
    if (!event || typeof event !== 'object') return 0;
    const loaded = typeof event.loaded === 'number' && Number.isFinite(event.loaded) ? event.loaded : 0;
    const total = typeof event.total === 'number' && Number.isFinite(event.total) ? event.total : 0;
    const ratio = total > 0 ? loaded / total : loaded;
    return Math.max(0, Math.min(100, Math.round(ratio * 100)));
  }

  function formatLocalTranslatorError(err, sourceLanguage, targetLanguage, userAgent) {
    const rawMsg = err && err.message ? String(err.message) : '语言包暂不可用';
    const pairLabel = sourceLanguage && targetLanguage ? ` (${sourceLanguage} → ${targetLanguage})` : '';
    if (/permissions policy|feature policy|cross-origin|not allowed in this document/i.test(rawMsg)) {
      return `当前跨域内嵌页面受浏览器安全策略限制，无法调用端侧本地模型${pairLabel}，请在弹窗切换其他引擎或在原页面打开。`;
    }
    if (/Other generic failures/i.test(rawMsg)) {
      const diagUrl = getLocalDiagnosticsUrl(userAgent);
      return `浏览器端侧模型下载或初始化失败${pairLabel}：请检查网络代理、系统盘剩余空间，或访问 ${diagUrl} 查看组件状态，也可先切回 AI 极速接口。`;
    }
    return `端侧本地翻译失败：${rawMsg}`;
  }

  function pickDetectedLanguage(results, text) {
    if (!Array.isArray(results) || results.length === 0) return null;
    const lettersOnly = extractLettersOnly(text || '');
    const total = lettersOnly.length || 1;
    const latinCount = (lettersOnly.match(/[A-Za-z\u00C0-\u024F]/g) || []).length;
    const latinRatio = latinCount / total;
    const isPredominantlyLatin = latinCount >= 4 && latinRatio >= 0.65;

    for (let i = 0; i < results.length; i++) {
      const item = results[i];
      if (!item || !item.detectedLanguage) continue;
      const raw = String(item.detectedLanguage).trim();
      const lower = raw.toLowerCase();
      if (!lower || lower === 'und') continue;
      if (/-latn$/i.test(lower)) continue;

      const conf = typeof item.confidence === 'number' ? item.confidence : 1;
      if (conf < 0.55) continue;

      // Reject misclassified classical Latin on short ASCII/slang words like "Ratio"
      if (lower === 'la' && lettersOnly.length <= 20) continue;

      // Reject zh-* when text is overwhelmingly Latin (e.g. "This famous restaurant 北京烤鸭 is awesome")
      if (lower.startsWith('zh') && isPredominantlyLatin) continue;

      if (lower.startsWith('zh')) return 'zh';
      return lower.split('-')[0];
    }

    return null;
  }

  function splitTextForLocalTranslate(text, maxChunkLen) {
    const str = String(text || '');
    const limit = Math.max(200, Number(maxChunkLen || 1200));
    if (str.length <= limit) return [str];

    const sentences = str.split(/(?<=[.!?。！？\n])\s+/);
    const chunks = [];
    let current = '';

    for (let i = 0; i < sentences.length; i++) {
      const seg = sentences[i];
      if (!seg) continue;
      if (current && current.length + 1 + seg.length > limit) {
        chunks.push(current);
        current = '';
      }
      if (seg.length > limit) {
        if (current) {
          chunks.push(current);
          current = '';
        }
        for (let offset = 0; offset < seg.length; offset += limit) {
          chunks.push(seg.slice(offset, offset + limit));
        }
      } else {
        current = current ? `${current} ${seg}` : seg;
      }
    }
    if (current) chunks.push(current);
    return chunks.length > 0 ? chunks : [str];
  }

  function maskCodeTokens(text, tokens) {
    const str = String(text || '');
    if (!str || !Array.isArray(tokens) || tokens.length === 0) {
      return { maskedText: str, entries: [] };
    }

    // Deduplicate and sort longest-first so substrings do not corrupt longer tokens
    const unique = [];
    const seen = new Set();
    for (let i = 0; i < tokens.length; i++) {
      const tok = normalizeText(tokens[i]);
      if (!tok || tok.length < 2 || tok.length > 120 || seen.has(tok)) continue;
      seen.add(tok);
      unique.push(tok);
    }
    unique.sort((a, b) => b.length - a.length);

    let masked = str;
    const entries = [];
    for (let i = 0; i < unique.length; i++) {
      const tok = unique[i];
      if (!masked.includes(tok)) continue;
      const idx = entries.length;
      const placeholder = `FTCODE${idx}Z`;
      if (masked.includes(placeholder)) continue;
      masked = masked.split(tok).join(placeholder);
      entries.push({ index: idx, placeholder, token: tok });
    }
    return { maskedText: masked, entries };
  }

  function unmaskCodeTokens(text, entries) {
    let out = String(text || '');
    if (!out || !Array.isArray(entries) || entries.length === 0) return out;
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (!entry || !entry.placeholder) continue;
      const { placeholder, token, index } = entry;
      const pattern = typeof index === 'number'
        ? `FT\\s*CODE\\s*${index}\\s*Z`
        : placeholder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(pattern, 'gi');
      out = out.replace(re, () => token);
    }
    return out;
  }

  function createThinkTagFilter() {
    const OPEN_TAG = '<think>';
    const CLOSE_TAG = '</think>';
    let inThink = false;
    let trimLeadingAfterThink = false;
    let carry = '';

    function findPartialPrefixLen(str, tag) {
      const lower = str.toLowerCase();
      const maxLen = Math.min(lower.length, tag.length - 1);
      for (let len = maxLen; len > 0; len--) {
        if (tag.startsWith(lower.slice(lower.length - len))) {
          return len;
        }
      }
      return 0;
    }

    return {
      push(chunk) {
        if (!chunk) return '';
        let data = carry + String(chunk);
        carry = '';
        let out = '';

        while (data.length > 0) {
          if (inThink) {
            const lower = data.toLowerCase();
            const closeIdx = lower.indexOf(CLOSE_TAG);
            if (closeIdx !== -1) {
              data = data.slice(closeIdx + CLOSE_TAG.length);
              inThink = false;
              trimLeadingAfterThink = true;
              continue;
            }
            // Keep only enough tail to detect a split </think> across chunks
            const keepLen = Math.min(data.length, CLOSE_TAG.length - 1);
            carry = data.slice(data.length - keepLen);
            data = '';
          } else {
            if (trimLeadingAfterThink) {
              const trimmed = data.replace(/^\s+/, '');
              if (trimmed.length === 0) {
                data = '';
                break;
              }
              data = trimmed;
              trimLeadingAfterThink = false;
            }

            const lower = data.toLowerCase();
            const openIdx = lower.indexOf(OPEN_TAG);
            if (openIdx !== -1) {
              if (openIdx > 0) {
                out += data.slice(0, openIdx);
              }
              data = data.slice(openIdx + OPEN_TAG.length);
              inThink = true;
              continue;
            }

            const partialLen = findPartialPrefixLen(data, OPEN_TAG);
            if (partialLen > 0) {
              out += data.slice(0, data.length - partialLen);
              carry = data.slice(data.length - partialLen);
              data = '';
            } else {
              out += data;
              data = '';
            }
          }
        }

        return out;
      },

      flush() {
        const tail = inThink ? '' : carry;
        carry = '';
        if (trimLeadingAfterThink) {
          trimLeadingAfterThink = false;
          return tail.replace(/^\s+/, '');
        }
        return tail;
      }
    };
  }

  function stripThinkTags(text) {
    const filter = createThinkTagFilter();
    return (filter.push(String(text || '')) + filter.flush()).trim();
  }

  function normalizeDomainRule(hostname) {
    let host = String(hostname || '').toLowerCase().trim();
    if (!host) return '';
    // Strip optional protocol/path if a user or legacy entry stored a URL-like string
    host = host.replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
    host = host.replace(/^\.+|\.+$/g, '');
    if (host.startsWith('www.') && host.length > 4) {
      host = host.slice(4);
    }
    return host;
  }

  function isDomainDisabled(hostname, disabledDomains) {
    if (!hostname || !Array.isArray(disabledDomains) || disabledDomains.length === 0) {
      return false;
    }
    const host = normalizeDomainRule(hostname);
    if (!host) return false;
    for (let i = 0; i < disabledDomains.length; i++) {
      const rule = normalizeDomainRule(disabledDomains[i]);
      if (!rule) continue;
      if (host === rule || host.endsWith(`.${rule}`)) {
        return true;
      }
    }
    return false;
  }

  function shouldSkipSelection(text, targetLang) {
    const clean = normalizeText(text);
    if (!clean || clean.length < 2 || clean.length > 260) return true;
    const noEmoji = normalizeText(stripEmojis(clean));
    if (!noEmoji || noEmoji.length < 2) return true;
    if (/^[\d\s.,:%+\-*/=<>()[\]{}|\\'"`~!@#$^&?_]+$/.test(noEmoji)) return true;
    if (CJK_NUMERIC_COUNTER_RE.test(noEmoji)) return true;
    if (/^(https?:\/\/\S+|www\.\S+|[\w.+-]+@[\w-]+\.[\w.-]+)$/i.test(noEmoji)) return true;

    const lettersOnly = extractLettersOnly(clean);
    if (!lettersOnly) return true;

    const cjkMatches = lettersOnly.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || [];
    const kanaMatches = lettersOnly.match(/[\u3040-\u309f\u30a0-\u30ff]/g) || [];
    const hangulMatches = lettersOnly.match(/[\uac00-\ud7af\u1100-\u11ff]/g) || [];
    const latinMatches = lettersOnly.match(/[A-Za-z\u00C0-\u024F]/g) || [];
    const total = lettersOnly.length;

    if ((targetLang === 'zh-CN' || targetLang === 'zh-TW') && cjkMatches.length / total > 0.5 && kanaMatches.length === 0 && hangulMatches.length === 0) {
      return true;
    }
    if (targetLang === 'en' && latinMatches.length / total > 0.85 && cjkMatches.length === 0 && kanaMatches.length === 0 && hangulMatches.length === 0) {
      if (NON_EN_DIACRITIC_RE.test(noEmoji) || NON_EN_WORD_RE.test(noEmoji)) {
        return false;
      }
      return true;
    }
    if (targetLang === 'ja' && kanaMatches.length / total > 0.35) {
      return true;
    }
    return false;
  }

  function buildSelectionPrompt(selection, targetLang, surroundingParagraph) {
    const langName = TARGET_LANG_LABELS[targetLang] || '简体中文';
    const systemContent = `Explain or translate the selected phrase into concise natural ${langName} using the context. Output 1-2 short sentences only, no markdown headers.`;

    const cleanSel = normalizeText(selection || '');
    const cleanPara = normalizeText(surroundingParagraph || '');
    const clippedPara = cleanPara.length > 360 ? cleanPara.slice(0, 360) : cleanPara;

    const userContent = clippedPara && clippedPara !== cleanSel
      ? `Context: ${clippedPara}\nSelected: ${cleanSel}`
      : cleanSel;

    return [
      { role: 'system', content: systemContent },
      { role: 'user', content: userContent }
    ];
  }

  function buildTranslationPrompt(text, targetLang, prevContext, includeContext) {
    const langName = TARGET_LANG_LABELS[targetLang] || '简体中文';
    const systemContent = `Translate accurately into natural ${langName}. Output only the translation.`;

    const cleanContext = includeContext ? normalizeText(prevContext || '') : '';
    const clippedContext = cleanContext.length > 120
      ? cleanContext.slice(cleanContext.length - 120)
      : cleanContext;

    const userContent = clippedContext
      ? `Context(do not translate): ${clippedContext}\n---\n${text}`
      : text;

    return [
      { role: 'system', content: systemContent },
      { role: 'user', content: userContent }
    ];
  }

  function parseSSELines(buffer) {
    const normalized = String(buffer || '').replace(/\r\n/g, '\n');
    const lastNewline = normalized.lastIndexOf('\n');
    if (lastNewline === -1) {
      return { deltas: [], done: false, remaining: normalized, usage: null };
    }

    const completePart = normalized.slice(0, lastNewline);
    const remaining = normalized.slice(lastNewline + 1);
    const lines = completePart.split('\n');

    const deltas = [];
    let done = false;
    let usage = null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line || line.startsWith(':')) continue;
      if (!line.startsWith('data:')) continue;

      const payload = line.slice(5).trim();
      if (!payload) continue;
      if (payload === '[DONE]') {
        done = true;
        break;
      }

      try {
        const parsed = JSON.parse(payload);
        if (parsed && parsed.usage && (typeof parsed.usage.prompt_tokens === 'number' || typeof parsed.usage.total_tokens === 'number')) {
          usage = parsed.usage;
        }
        const choice = parsed && Array.isArray(parsed.choices) ? parsed.choices[0] : null;
        const content = choice && choice.delta ? choice.delta.content : null;
        if (typeof content === 'string' && content.length > 0) {
          deltas.push(content);
        }
      } catch (_err) {
        // Safely ignore malformed or partial non-JSON lines
      }
    }

    return { deltas, done, remaining, usage };
  }

  class LookaheadScheduler {
    /**
     * @param {Object} options
     * @param {Function} options.transport (req, callbacks) => cancelFn
     * @param {Function} [options.getSettings] () => settings
     * @param {Function} [options.now] () => number
     */
    constructor(options) {
      if (!options || typeof options.transport !== 'function') {
        throw new Error('LookaheadScheduler requires a transport function');
      }
      this.transport = options.transport;
      this.getSettings = options.getSettings || (() => DEFAULT_SETTINGS);
      this.now = options.now || (() => Date.now());
      this.storage = options.storage || null;
      this.onInvalidate = typeof options.onInvalidate === 'function' ? options.onInvalidate : null;

      this.cache = new Map();
      this.inFlight = new Map();
      this.prefetchQueue = [];
      this.queuedKeys = new Set();
      this.activePrefetchCount = 0;
      this.shownKeys = new Set();

      this.stats = {
        focusCount: 0,
        prefetchHits: 0,
        globalCacheHits: 0,
        inFlightHits: 0,
        apiCalls: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        usageExact: false
      };
    }

    makeCacheKey(text) {
      const settings = this.getSettings();
      const targetLang = settings.targetLang || DEFAULT_SETTINGS.targetLang;
      const provider = settings.provider || DEFAULT_SETTINGS.provider;
      const modelScope = provider === 'openai_compat'
        ? `${provider}:${settings.apiUrl || ''}:${settings.model || ''}:${Boolean(settings.includeContext)}`
        : provider;
      return hashText(`${targetLang}|${modelScope}|${normalizeText(text)}`);
    }

    _getCached(key) {
      if (this.cache.has(key)) {
        return this.cache.get(key);
      }
      if (this.storage && typeof this.storage.get === 'function') {
        try {
          const stored = this.storage.get(key);
          if (stored && typeof stored.text === 'string' && stored.text.length > 0) {
            this.cache.set(key, stored);
            return stored;
          }
        } catch (_err) {
          // Ignore storage read errors
        }
      }
      return null;
    }

    _setCached(key, value) {
      this.cache.set(key, value);
      if (this.storage && typeof this.storage.set === 'function') {
        try {
          this.storage.set(key, value);
        } catch (_err) {
          // Ignore storage write errors
        }
      }
    }

    hasCached(text) {
      return Boolean(this._getCached(this.makeCacheKey(text)));
    }

    invalidate(text) {
      const key = this.makeCacheKey(text);
      this.cache.delete(key);
      this.shownKeys.delete(key);
      if (this.storage && typeof this.storage.remove === 'function') {
        try {
          this.storage.remove(key);
        } catch (_err) {
          // Ignore storage remove errors
        }
      }
      if (this.onInvalidate) {
        try {
          this.onInvalidate(key);
        } catch (_err) {
          // Ignore invalidate hook errors
        }
      }
    }

    cancelAllInFlight() {
      for (const job of this.inFlight.values()) {
        job.cancelled = true;
        if (typeof job.cancel === 'function') {
          try {
            job.cancel();
          } catch (_err) {
            // Ignore cancel errors
          }
        }
      }
      this.inFlight.clear();
      this.prefetchQueue = [];
      this.queuedKeys.clear();
      this.activePrefetchCount = 0;
    }

    clearCache() {
      this.cancelAllInFlight();
      this.cache.clear();
      this.shownKeys.clear();
      this.stats = {
        focusCount: 0,
        prefetchHits: 0,
        globalCacheHits: 0,
        inFlightHits: 0,
        apiCalls: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        usageExact: false
      };
      if (this.storage && typeof this.storage.clear === 'function') {
        try {
          this.storage.clear();
        } catch (_err) {
          // Ignore storage clear errors
        }
      }
    }

    getStats() {
      return { ...this.stats, cacheSize: this.cache.size };
    }

    prefetch(items) {
      const settings = this.getSettings();
      const lookaheadCount = Math.max(0, Number(settings.lookaheadCount ?? DEFAULT_SETTINGS.lookaheadCount));
      const candidates = Array.isArray(items) ? items.slice(0, lookaheadCount) : [];
      this._enqueuePrefetches(candidates);
    }

    _recordTokenUsage(text, prevContext, finalText, usage, settings) {
      if (usage && typeof usage.prompt_tokens === 'number' && typeof usage.completion_tokens === 'number') {
        const total = typeof usage.total_tokens === 'number'
          ? usage.total_tokens
          : usage.prompt_tokens + usage.completion_tokens;
        this.stats.promptTokens += usage.prompt_tokens;
        this.stats.completionTokens += usage.completion_tokens;
        this.stats.totalTokens += total;
        this.stats.usageExact = true;
        return;
      }

      const provider = (settings && settings.provider) || DEFAULT_SETTINGS.provider;
      if (provider !== 'openai_compat') return;

      const msgs = buildTranslationPrompt(
        text,
        settings.targetLang || DEFAULT_SETTINGS.targetLang,
        prevContext,
        Boolean(settings.includeContext)
      );
      const promptEst = estimateTokens(`${msgs[0].content}\n${msgs[1].content}`) + 8;
      const completionEst = estimateTokens(finalText);
      this.stats.promptTokens += promptEst;
      this.stats.completionTokens += completionEst;
      this.stats.totalTokens += promptEst + completionEst;
    }

    requestFocus(item, nextItems, callbacks) {
      const cb = callbacks || {};
      const settings = this.getSettings();
      const key = this.makeCacheKey(item.text);

      // Enqueue lookahead items regardless of cache hit so continuous reading stays warm
      const lookaheadCount = Math.max(0, Number(settings.lookaheadCount ?? DEFAULT_SETTINGS.lookaheadCount));
      const candidates = Array.isArray(nextItems) ? nextItems.slice(0, lookaheadCount) : [];

      const isNewFocus = !this.shownKeys.has(key);
      if (isNewFocus) {
        this.stats.focusCount += 1;
        this.shownKeys.add(key);
      }

      // 1. Instant cache hit (0ms)
      const cached = this._getCached(key);
      if (cached) {
        if (isNewFocus) {
          this.stats.prefetchHits += 1;
        }
        if (typeof cb.onComplete === 'function') {
          cb.onComplete({
            text: cached.text,
            cacheHit: true,
            inFlightHit: false,
            elapsedMs: 0
          });
        }
        this._enqueuePrefetches(candidates);
        return () => {};
      }

      // 2. Attach to existing in-flight job (likely an active background prefetch!)
      if (this.inFlight.has(key)) {
        const job = this.inFlight.get(key);
        let countedInFlightHit = false;
        if (job.isPrefetch && !job.upgraded) {
          job.upgraded = true;
          if (isNewFocus) {
            this.stats.inFlightHits += 1;
            this.stats.prefetchHits += 1;
            countedInFlightHit = true;
          }
        }

        const listener = {
          key,
          isNewFocus,
          countedInFlightHit,
          onDelta: cb.onDelta,
          onComplete: cb.onComplete,
          onError: cb.onError
        };
        job.listeners.add(listener);

        if (typeof cb.onStart === 'function') {
          cb.onStart({ attached: true, partialText: job.buffer });
        }
        if (job.buffer && typeof cb.onDelta === 'function') {
          cb.onDelta(job.buffer, job.buffer);
        }

        this._enqueuePrefetches(candidates);
        return () => {
          job.listeners.delete(listener);
          if (!this.cache.has(key) && listener.isNewFocus) {
            this.shownKeys.delete(key);
            this.stats.focusCount = Math.max(0, this.stats.focusCount - 1);
            listener.isNewFocus = false;
          }
          if (listener.countedInFlightHit) {
            this.stats.inFlightHits = Math.max(0, this.stats.inFlightHits - 1);
            this.stats.prefetchHits = Math.max(0, this.stats.prefetchHits - 1);
            listener.countedInFlightHit = false;
            job.upgraded = false;
          }
          if (job.listeners.size === 0 && !job.isPrefetch) {
            job.cancelled = true;
            this.inFlight.delete(key);
            if (typeof job.cancel === 'function') {
              try {
                job.cancel();
              } catch (_err) {
                // Ignore cancel errors
              }
            }
          }
        };
      }

      // 3. Remove from prefetch queue if it was waiting there and elevate to immediate focus
      this._removeFromQueue(key);

      if (typeof cb.onStart === 'function') {
        cb.onStart({ attached: false, partialText: '' });
      }

      const listener = {
        key,
        isNewFocus,
        countedInFlightHit: false,
        onDelta: cb.onDelta,
        onComplete: cb.onComplete,
        onError: cb.onError
      };

      const job = this._startJob({
        key,
        text: item.text,
        prevContext: item.prevContext || '',
        codeTokens: item.codeTokens || null,
        force: Boolean(item.force),
        isPrefetch: false,
        listener
      });

      this._enqueuePrefetches(candidates);

      return () => {
        job.listeners.delete(listener);
        if (!this.cache.has(key) && listener.isNewFocus) {
          this.shownKeys.delete(key);
          this.stats.focusCount = Math.max(0, this.stats.focusCount - 1);
          listener.isNewFocus = false;
        }
        if (job.listeners.size === 0 && !job.isPrefetch) {
          job.cancelled = true;
          this.inFlight.delete(key);
          if (typeof job.cancel === 'function') {
            try {
              job.cancel();
            } catch (_err) {
              // Ignore cancel errors
            }
          }
        }
      };
    }

    _removeFromQueue(key) {
      if (!this.queuedKeys.has(key)) return;
      this.queuedKeys.delete(key);
      this.prefetchQueue = this.prefetchQueue.filter((entry) => entry.key !== key);
    }

    _enqueuePrefetches(items) {
      if (!items || items.length === 0) return;
      for (let i = 0; i < items.length; i++) {
        const entry = items[i];
        if (!entry || !entry.text) continue;
        const key = this.makeCacheKey(entry.text);
        if (this._getCached(key) || this.inFlight.has(key) || this.queuedKeys.has(key)) {
          continue;
        }
        this.queuedKeys.add(key);
        this.prefetchQueue.push({
          key,
          text: entry.text,
          prevContext: entry.prevContext || '',
          codeTokens: entry.codeTokens || null
        });
      }
      this._drainPrefetchQueue();
    }

    _drainPrefetchQueue() {
      const settings = this.getSettings();
      const maxConc = Math.max(1, Number(settings.maxConcurrentPrefetch ?? DEFAULT_SETTINGS.maxConcurrentPrefetch));

      while (this.activePrefetchCount < maxConc && this.prefetchQueue.length > 0) {
        const next = this.prefetchQueue.shift();
        this.queuedKeys.delete(next.key);

        if (this._getCached(next.key) || this.inFlight.has(next.key)) {
          continue;
        }

        this.activePrefetchCount += 1;
        this._startJob({
          key: next.key,
          text: next.text,
          prevContext: next.prevContext,
          codeTokens: next.codeTokens || null,
          force: false,
          isPrefetch: true,
          listener: null
        });
      }
    }

    _startJob({ key, text, prevContext, codeTokens, force, isPrefetch, listener }) {
      this.stats.apiCalls += 1;
      const startedAt = this.now();
      const jobSettings = this.getSettings();
      const job = {
        key,
        isPrefetch,
        upgraded: false,
        cancelled: false,
        buffer: '',
        listeners: new Set(),
        cancel: null
      };
      if (listener) {
        job.listeners.add(listener);
      }
      this.inFlight.set(key, job);

      const finalizePrefetchSlot = () => {
        if (job.isPrefetch) {
          this.activePrefetchCount = Math.max(0, this.activePrefetchCount - 1);
          this._drainPrefetchQueue();
        }
      };

      const handleError = (err) => {
        if (job.cancelled) return;
        this.inFlight.delete(key);
        for (const l of job.listeners) {
          if (l.isNewFocus && l.key) {
            this.shownKeys.delete(l.key);
            this.stats.focusCount = Math.max(0, this.stats.focusCount - 1);
          }
          if (l.countedInFlightHit) {
            this.stats.inFlightHits = Math.max(0, this.stats.inFlightHits - 1);
            this.stats.prefetchHits = Math.max(0, this.stats.prefetchHits - 1);
          }
          if (typeof l.onError === 'function') {
            l.onError(err);
          }
        }
        job.listeners.clear();
        finalizePrefetchSlot();
      };

      try {
        const cancelFn = this.transport(
          {
            key,
            text,
            prevContext,
            codeTokens: codeTokens || null,
            force: Boolean(force),
            isPrefetch,
            settings: jobSettings
          },
          {
            onDelta: (delta) => {
              if (job.cancelled || !delta) return;
              job.buffer += delta;
              for (const l of job.listeners) {
                if (typeof l.onDelta === 'function') {
                  l.onDelta(delta, job.buffer);
                }
              }
            },
            onComplete: (finalText, usage, meta) => {
              if (job.cancelled) return;
              const resolved = typeof finalText === 'string' && finalText.length > 0
                ? finalText
                : job.buffer;
              const isGlobalCacheHit = Boolean(meta && meta.globalCacheHit);
              const elapsedMs = Math.max(1, this.now() - startedAt);
              this.inFlight.delete(key);
              if (isGlobalCacheHit) {
                this.stats.apiCalls = Math.max(0, this.stats.apiCalls - 1);
                this.stats.globalCacheHits += 1;
              }
              if (resolved) {
                this._setCached(key, { text: resolved, providerElapsedMs: elapsedMs });
                if (!isGlobalCacheHit) {
                  this._recordTokenUsage(text, prevContext, resolved, usage || null, jobSettings);
                }
              }
              for (const l of job.listeners) {
                if (isGlobalCacheHit && l.isNewFocus && !l.countedInFlightHit) {
                  this.stats.prefetchHits += 1;
                }
                if (typeof l.onComplete === 'function') {
                  l.onComplete({
                    text: resolved,
                    cacheHit: false,
                    globalCacheHit: isGlobalCacheHit,
                    inFlightHit: job.upgraded,
                    elapsedMs
                  });
                }
              }
              job.listeners.clear();
              finalizePrefetchSlot();
            },
            onError: handleError
          }
        );

        job.cancel = typeof cancelFn === 'function' ? cancelFn : () => {};
      } catch (err) {
        handleError(err);
      }

      return job;
    }
  }

  return {
    DEFAULT_SETTINGS,
    PROVIDER_PRESETS,
    TARGET_LANG_LABELS,
    normalizeText,
    hashText,
    estimateTokens,
    isInlineFormattingTag,
    isBlockOrCustomTag,
    isSameBaseLang,
    stripEmojis,
    detectScriptLangHint,
    detectFallbackScriptLang,
    normalizeAvailabilityStatus,
    getLocalTargetCandidates,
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
    normalizeDomainRule,
    isDomainDisabled,
    shouldSkipText,
    shouldSkipSelection,
    buildTranslationPrompt,
    buildSelectionPrompt,
    parseSSELines,
    LookaheadScheduler
  };
});
