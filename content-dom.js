/* global FocusFlowCore */
(function (root) {
  'use strict';

  const ns = root.__FocusFlowModules = root.__FocusFlowModules || {};

  ns.createDom = function createDom(core, deps) {
    const {
      normalizeText,
      isInlineFormattingTag,
      isBlockOrCustomTag,
      shouldSkipText
    } = core;

    const getSettings = deps.getSettings;
    const onUrlCheck = deps.onUrlCheck || (() => {});

    const styledShadowRoots = new WeakSet();
    const observedShadowRoots = new WeakSet();
    let cachedParagraphs = [];
    let cachedParagraphsAt = 0;

    const IGNORED_CLOSEST_SELECTOR = [
      '.ft-translation-box',
      '.ft-popover',
      '.ft-sel-btn',
      '.ft-sel-card',
      '.ft-hud',
      '.ft-toast',
      'script',
      'style',
      'noscript',
      'pre',
      'kbd',
      'samp',
      'nav',
      'header',
      'footer',
      'button',
      'input',
      'textarea',
      'select',
      'svg',
      '[contenteditable]:not([contenteditable="false"])',
      '.blob-code',
      '.blob-wrapper',
      '.diff-table',
      '.diff-text-cell',
      '.react-code-lines',
      '[data-code-marker]',
      '#simplebox-placeholder',
      'ytd-comment-simplebox-renderer',
      'ytd-commentbox',
      'ytd-masthead',
      'ytd-guide-renderer',
      'ytd-mini-guide-renderer',
      'tp-yt-paper-button',
      'yt-button-shape',
      'ytd-badge-supported-renderer',
      '#header-author',
      '#published-time-text',
      '#vote-count-middle',
      '#toolbar',
      '#action-buttons'
    ].join(',');

    const BLOCK_CANDIDATE_SELECTOR = [
      'p', 'li', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
      'td', 'dd', 'dt', 'figcaption', 'summary', 'div',
      'yt-attributed-string', 'yt-formatted-string',
      '[data-testid="tweetText"]', '[data-testid="UserDescription"]',
      'a[slot="title"]',
      '#message.yt-live-chat-text-message-renderer',
      'yt-live-chat-paid-message-renderer #message',
      'yt-live-chat-membership-item-renderer #message',
      '#description-inline-expander #snippet-text',
      'ytd-text-inline-expander #snippet-text',
      '[data-a-target="chat-message-text"]',
      '.yt-core-attributed-string[role="text"]'
    ].join(', ');

    const NESTED_BLOCK_TAG_SET = new Set([
      'P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
      'LI', 'BLOCKQUOTE', 'ARTICLE', 'SECTION', 'MAIN', 'UL', 'OL', 'TABLE', 'PRE',
      'YT-ATTRIBUTED-STRING', 'YT-FORMATTED-STRING'
    ]);

    const NESTED_TRANSLATABLE_SELECTOR = 'p, li, blockquote, h1, h2, h3, h4, h5, h6, yt-attributed-string, yt-formatted-string';

    const RICH_TEXT_ATOM_SELECTOR = [
      'yt-attributed-string',
      'yt-formatted-string',
      '[data-testid="tweetText"]',
      '[data-testid="UserDescription"]',
      'a[slot="title"]',
      '#message.yt-live-chat-text-message-renderer',
      'yt-live-chat-paid-message-renderer #message',
      'yt-live-chat-membership-item-renderer #message',
      '#description-inline-expander #snippet-text',
      'ytd-text-inline-expander #snippet-text',
      '[data-a-target="chat-message-text"]'
    ].join(', ');

    const CANDIDATE_TAG_SET = new Set([
      'P', 'LI', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
      'TD', 'DD', 'DT', 'FIGCAPTION', 'SUMMARY', 'DIV',
      'YT-ATTRIBUTED-STRING', 'YT-FORMATTED-STRING'
    ]);

    const SKIP_TEXT_TAG_NAMES = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'PRE']);
    const INTERACTIVE_OR_MEDIA_SELECTOR = 'button, input, textarea, select, video, audio, canvas, iframe, form, nav, aside, [role="button"], [role="menu"], [role="navigation"]';
    const LAYOUT_BOUNDARY_TAGS = new Set(['ARTICLE', 'SECTION', 'MAIN', 'ASIDE', 'FORM', 'NAV', 'HEADER', 'FOOTER', 'BODY', 'HTML']);

    const SHADOW_STYLE_CSS = [
      '.ft-hover-target{outline:2px solid rgba(79,70,229,.3)!important;outline-offset:4px!important;border-radius:6px!important;}',
      '.ft-translation-box{display:block!important;margin:6px 0 12px 0;padding:9px 13px;border-left:3px solid #4f46e5;border-radius:0 8px 8px 0;background:rgba(79,70,229,.06);color:#1e293b;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;font-size:.94em;line-height:1.68;box-sizing:border-box;white-space:pre-wrap;word-break:break-word;text-align:left;}',
      '.ft-translation-box.ft-theme-dark{border-left-color:#818cf8;background:rgba(99,102,241,.16);color:#e2e8f0;}',
      '.ft-translation-box.ft-style-minimal{margin:4px 0 10px 0;padding:3px 2px;border-left:none;border-radius:0;background:transparent;color:#475569;}',
      '.ft-translation-box.ft-style-minimal.ft-theme-dark{background:transparent;color:#a5b4fc;}',
      '.ft-translation-box.ft-style-minimal .ft-translation-header{margin-bottom:1px;opacity:.62;transition:opacity 120ms ease;}',
      '.ft-translation-box.ft-style-minimal:hover .ft-translation-header{opacity:1;}',
      '.ft-translation-header{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:3px;font-size:11px;line-height:1.2;user-select:none;}',
      '.ft-translation-badge{display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:999px;font-weight:600;}',
      '.ft-badge-hit{background:rgba(16,185,129,.15);color:#047857;}.ft-theme-dark .ft-badge-hit{background:rgba(16,185,129,.22);color:#6ee7b7;}',
      '.ft-badge-stream{background:rgba(79,70,229,.12);color:#4338ca;}.ft-theme-dark .ft-badge-stream{background:rgba(129,140,248,.24);color:#c7d2fe;}',
      '.ft-badge-loading{background:rgba(100,116,139,.12);color:#475569;}.ft-theme-dark .ft-badge-loading{background:rgba(148,163,184,.2);color:#cbd5e1;}',
      '.ft-badge-error{background:rgba(239,68,68,.14);color:#b91c1c;}.ft-theme-dark .ft-badge-error{background:rgba(248,113,113,.22);color:#fca5a5;}',
      '.ft-box-actions{display:inline-flex;align-items:center;gap:2px;}',
      '.ft-box-btn,.ft-close-btn{border:none;background:transparent;color:#64748b;cursor:pointer;font-size:11px;padding:2px 6px;border-radius:4px;}',
      '.ft-box-btn:hover,.ft-close-btn:hover{background:rgba(100,116,139,.16);color:#0f172a;}',
      '.ft-theme-dark .ft-box-btn,.ft-theme-dark .ft-close-btn{color:#94a3b8;}',
      '.ft-theme-dark .ft-box-btn:hover,.ft-theme-dark .ft-close-btn:hover{background:rgba(148,163,184,.22);color:#f8fafc;}',
      '.ft-translation-text{display:block;}',
      '.ft-action-btn{margin-top:8px;border:1px solid rgba(79,70,229,.35);background:rgba(79,70,229,.1);color:#4338ca;border-radius:6px;padding:4px 10px;font-size:12px;font-weight:600;cursor:pointer;display:inline-block;}',
      '.ft-action-btn:hover{background:rgba(79,70,229,.18);}',
      '.ft-theme-dark .ft-action-btn{border-color:rgba(129,140,248,.4);background:rgba(129,140,248,.18);color:#c7d2fe;}',
      '.ft-pulse-dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:#4f46e5;animation:ftPulse .9s infinite ease-in-out;}',
      '@keyframes ftPulse{0%,100%{opacity:.35;transform:scale(.85);}50%{opacity:1;transform:scale(1.1);}}'
    ].join('');

    function getEventDeepTarget(ev) {
      if (ev && typeof ev.composedPath === 'function') {
        const path = ev.composedPath();
        if (path && path.length > 0) return path[0];
      }
      return ev ? ev.target : null;
    }

    function deepClosest(node, selector) {
      let cur = node;
      while (cur) {
        if (cur.nodeType === Node.ELEMENT_NODE) {
          const hit = cur.closest ? cur.closest(selector) : null;
          if (hit) return hit;
          const rootNode = cur.getRootNode ? cur.getRootNode() : null;
          if (rootNode && typeof ShadowRoot !== 'undefined' && rootNode instanceof ShadowRoot && rootNode.host) {
            cur = rootNode.host;
            continue;
          }
          return null;
        }
        cur = cur.parentNode;
      }
      return null;
    }

    function getLayoutParent(el) {
      if (!el) return null;
      if (el.parentElement) return el.parentElement;
      const rootNode = el.getRootNode ? el.getRootNode() : null;
      if (rootNode && typeof ShadowRoot !== 'undefined' && rootNode instanceof ShadowRoot && rootNode.host) {
        return rootNode.host;
      }
      return null;
    }

    function ensureShadowStyle(el) {
      if (!el || typeof el.getRootNode !== 'function') return;
      const rootNode = el.getRootNode();
      if (typeof ShadowRoot !== 'undefined' && rootNode instanceof ShadowRoot && !styledShadowRoots.has(rootNode)) {
        styledShadowRoots.add(rootNode);
        const styleEl = document.createElement('style');
        styleEl.setAttribute('data-focusflow-shadow-style', 'true');
        styleEl.textContent = SHADOW_STYLE_CSS;
        rootNode.appendChild(styleEl);
      }
    }

    function isOwnNode(node) {
      if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
      if (node.classList && (
        node.classList.contains('ft-translation-box') ||
        node.classList.contains('ft-popover') ||
        node.classList.contains('ft-sel-btn') ||
        node.classList.contains('ft-sel-card') ||
        node.classList.contains('ft-hud') ||
        node.classList.contains('ft-toast')
      )) {
        return true;
      }
      if (node.getAttribute && node.getAttribute('data-focusflow-shadow-style') === 'true') {
        return true;
      }
      return Boolean(deepClosest(node, '.ft-translation-box, .ft-popover, .ft-sel-btn, .ft-sel-card, .ft-hud, .ft-toast'));
    }

    function getPageLangHint() {
      return (document.documentElement && document.documentElement.lang) || '';
    }

    function isElementVisible(el) {
      if (!el || !el.isConnected) return false;
      if (deepClosest(el, IGNORED_CLOSEST_SELECTOR)) return false;
      const style = window.getComputedStyle(el);
      if (!style || style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }

    function collectCleanText(node) {
      if (!node) return '';
      if (node.nodeType === Node.TEXT_NODE) {
        return node.nodeValue || '';
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return '';
      if (SKIP_TEXT_TAG_NAMES.has(node.tagName)) return '';
      if (node.classList && (node.classList.contains('ft-translation-box') || node.classList.contains('sitebit'))) return '';

      let out = '';
      const children = node.childNodes;
      for (let i = 0; i < children.length; i++) {
        out += collectCleanText(children[i]);
      }
      return out;
    }

    function hasForeignInteractiveOrMedia(el) {
      if (!el || typeof el.querySelectorAll !== 'function') return false;
      const matches = el.querySelectorAll(INTERACTIVE_OR_MEDIA_SELECTOR);
      for (let i = 0; i < matches.length; i++) {
        if (!matches[i].closest('.ft-translation-box')) {
          return true;
        }
      }
      return false;
    }

    function collectDirectInlineText(el) {
      if (!el) return '';
      let hasDirectTextNode = false;
      let hasLeadInlineEl = false;
      let out = '';
      const children = el.childNodes;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (child.nodeType === Node.TEXT_NODE) {
          const val = child.nodeValue || '';
          if (val.trim().length >= 5) {
            hasDirectTextNode = true;
          }
          out += val;
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          if (child.classList && child.classList.contains('ft-translation-box')) continue;
          if (isBlockOrCustomTag(child.tagName) || !isInlineFormattingTag(child.tagName)) break;
          const inlineTxt = collectCleanText(child);
          if (inlineTxt.trim().length >= 4) {
            hasLeadInlineEl = true;
          }
          out += inlineTxt;
        }
      }
      const normalized = normalizeText(out);
      if (!normalized) return '';
      if (hasDirectTextNode) return normalized;
      if (hasLeadInlineEl && normalized.length >= 12) return normalized;
      return '';
    }

    function hasSubstantialLeadText(leadText) {
      if (!leadText) return false;
      if (leadText.length >= 8) return true;
      if (/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(leadText) && leadText.length >= 2) return true;
      return leadText.length >= 5 && /\s/.test(leadText);
    }

    function hasNestedTextBlock(el) {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT);
      let node = walker.nextNode();
      while (node) {
        if (node.classList && node.classList.contains('ft-translation-box')) {
          node = walker.nextNode();
          continue;
        }
        if (isBlockOrCustomTag(node.tagName) || (node.getAttribute && node.getAttribute('data-testid') === 'tweetText')) {
          const t = normalizeText(node.textContent || '');
          if (t.length >= 4) {
            return true;
          }
        }
        node = walker.nextNode();
      }
      return false;
    }

    function isMixedLeadDiv(el) {
      if (!el || el.tagName !== 'DIV') return false;
      if (el.getAttribute('data-testid') === 'tweetText' || el.getAttribute('data-testid') === 'UserDescription') {
        return false;
      }
      return hasNestedTextBlock(el) && hasSubstantialLeadText(collectDirectInlineText(el));
    }

    function extractCleanText(el) {
      if (!el) return '';
      if (isMixedLeadDiv(el)) {
        return collectDirectInlineText(el);
      }
      return normalizeText(collectCleanText(el));
    }

    function extractInlineCodeTokens(el) {
      if (!el || el.nodeType !== Node.ELEMENT_NODE) return [];
      const tokens = [];
      const codeEls = el.querySelectorAll('code');
      const mixed = isMixedLeadDiv(el);
      for (let i = 0; i < codeEls.length; i++) {
        const c = codeEls[i];
        if (c.closest('pre, .ft-translation-box')) continue;
        if (mixed) {
          let inNested = false;
          let p = c.parentElement;
          while (p && p !== el) {
            if (NESTED_BLOCK_TAG_SET.has(p.tagName)) {
              inNested = true;
              break;
            }
            p = p.parentElement;
          }
          if (inNested) continue;
        }
        const txt = normalizeText(c.textContent || '');
        if (txt.length >= 2 && txt.length <= 120) {
          tokens.push(txt);
        }
      }
      return tokens;
    }

    function isValidCandidateBlock(el) {
      if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
      if (deepClosest(el, IGNORED_CLOSEST_SELECTOR)) return false;

      const tag = el.tagName.toLowerCase();
      const isRichAtom = Boolean(el.matches && el.matches(RICH_TEXT_ATOM_SELECTOR));

      if (!isRichAtom) {
        const parentAtom = el.parentElement ? deepClosest(el.parentElement, RICH_TEXT_ATOM_SELECTOR) : null;
        if (parentAtom) return false;
      }

      if (tag === 'div' && !isRichAtom) {
        if (hasForeignInteractiveOrMedia(el)) {
          return false;
        }
        if (hasNestedTextBlock(el) && !hasSubstantialLeadText(collectDirectInlineText(el))) {
          return false;
        }
      } else if (tag === 'td') {
        if (el.children.length === 1 && el.children[0].tagName === 'CODE') {
          return false;
        }
        if (el.querySelector(NESTED_TRANSLATABLE_SELECTOR)) {
          return false;
        }
      } else if (
        tag === 'blockquote' || tag === 'li' || tag === 'dd' || tag === 'dt' ||
        tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4' || tag === 'h5' || tag === 'h6'
      ) {
        if (el.querySelector(NESTED_TRANSLATABLE_SELECTOR)) {
          return false;
        }
      }

      const settings = getSettings();
      const text = extractCleanText(el);
      if (shouldSkipText(text, settings.targetLang, { pageLang: getPageLangHint() })) return false;
      if (tag === 'div' && !isRichAtom && text.length > 2500) return false;

      if (!isElementVisible(el)) return false;
      if (tag === 'div' && !isRichAtom) {
        const rect = el.getBoundingClientRect();
        if (rect.height > 850) return false;
      }
      return true;
    }

    function findTranslatableElement(target) {
      if (!target) return null;
      const elStart = target.nodeType === Node.ELEMENT_NODE ? target : target.parentElement;
      if (!elStart) return null;
      if (deepClosest(elStart, IGNORED_CLOSEST_SELECTOR)) return null;

      const richAtom = deepClosest(elStart, RICH_TEXT_ATOM_SELECTOR);
      if (richAtom && isValidCandidateBlock(richAtom)) {
        return richAtom;
      }

      let cur = elStart;
      let steps = 0;
      while (cur && steps < 8) {
        steps += 1;
        if (cur.nodeType === Node.ELEMENT_NODE) {
          if (deepClosest(cur, IGNORED_CLOSEST_SELECTOR)) return null;
          if (cur.matches && cur.matches(BLOCK_CANDIDATE_SELECTOR) && isValidCandidateBlock(cur)) {
            return cur;
          }
          if (LAYOUT_BOUNDARY_TAGS.has(cur.tagName)) return null;
          if (cur !== elStart && isBlockOrCustomTag(cur.tagName)) return null;
        }
        cur = getLayoutParent(cur);
      }
      return null;
    }

    function isQuickCandidateNode(el) {
      if (CANDIDATE_TAG_SET.has(el.tagName)) return true;
      if (el.tagName === 'A' && el.getAttribute && el.getAttribute('slot') === 'title') return true;
      if (el.getAttribute) {
        const testId = el.getAttribute('data-testid');
        if (testId === 'tweetText' || testId === 'UserDescription') return true;
        if (el.getAttribute('data-a-target') === 'chat-message-text') return true;
      }
      if (el.id === 'snippet-text' && el.closest && el.closest('ytd-text-inline-expander, #description-inline-expander')) {
        return true;
      }
      if (el.id === 'message') {
        if (el.classList && el.classList.contains('yt-live-chat-text-message-renderer')) return true;
        if (el.closest && el.closest('yt-live-chat-paid-message-renderer, yt-live-chat-membership-item-renderer')) return true;
      }
      if (el.tagName === 'SPAN' && el.classList) {
        if (el.classList.contains('yt-core-attributed-string') && el.getAttribute('role') === 'text') return true;
      }
      return false;
    }

    const domObserver = new MutationObserver((mutations) => {
      onUrlCheck();
      for (let i = 0; i < mutations.length; i++) {
        const m = mutations[i];
        if (isOwnNode(m.target)) continue;

        let onlyOwnChanges = true;
        for (let j = 0; j < m.addedNodes.length; j++) {
          if (!isOwnNode(m.addedNodes[j])) {
            onlyOwnChanges = false;
            break;
          }
        }
        if (onlyOwnChanges) {
          for (let j = 0; j < m.removedNodes.length; j++) {
            if (!isOwnNode(m.removedNodes[j])) {
              onlyOwnChanges = false;
              break;
            }
          }
        }
        if (onlyOwnChanges) continue;

        cachedParagraphsAt = 0;
        break;
      }
    });

    if (document.body) {
      domObserver.observe(document.body, { childList: true, subtree: true });
    }

    function observeShadowRootIfNeeded(sr) {
      if (!sr || observedShadowRoots.has(sr)) return;
      observedShadowRoots.add(sr);
      try {
        domObserver.observe(sr, { childList: true, subtree: true });
      } catch (_err) {}
    }

    function collectDeepCandidates(rootNode, list, depth) {
      if (!rootNode || depth > 6) return;
      const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_ELEMENT);
      let node = walker.nextNode();
      while (node) {
        if (isQuickCandidateNode(node) && isValidCandidateBlock(node)) {
          list.push(node);
        }
        if (node.shadowRoot) {
          observeShadowRootIfNeeded(node.shadowRoot);
          collectDeepCandidates(node.shadowRoot, list, depth + 1);
        }
        node = walker.nextNode();
      }
    }

    function getPageParagraphs(forceRefresh) {
      const now = Date.now();
      if (!forceRefresh && cachedParagraphs.length > 0 && now - cachedParagraphsAt < 1500) {
        return cachedParagraphs;
      }
      const list = [];
      if (document.body) {
        collectDeepCandidates(document.body, list, 0);
      }
      cachedParagraphs = list;
      cachedParagraphsAt = now;
      return list;
    }

    function resetCachedParagraphs() {
      cachedParagraphs = [];
      cachedParagraphsAt = 0;
    }

    function getCachedParagraphs() {
      return cachedParagraphs;
    }

    function findAdjacentCandidates(el, count, direction) {
      const out = [];
      if (!el || !el.isConnected || count <= 0) return out;
      const rootNode = typeof el.getRootNode === 'function' ? el.getRootNode() : document;
      const isShadow = typeof ShadowRoot !== 'undefined' && rootNode instanceof ShadowRoot;
      const walkRoot = rootNode === document ? document.body : rootNode;
      if (!walkRoot) return out;

      const mixedLead = isMixedLeadDiv(el);
      try {
        const walker = document.createTreeWalker(walkRoot, NodeFilter.SHOW_ELEMENT);
        walker.currentNode = el;
        let steps = 0;
        const maxSteps = 500;
        while (out.length < count && steps < maxSteps) {
          steps += 1;
          const node = direction >= 0 ? walker.nextNode() : walker.previousNode();
          if (!node) break;
          if (node.closest && node.closest('.ft-translation-box')) continue;
          if (direction >= 0 && el.contains(node) && !mixedLead) continue;
          if (isQuickCandidateNode(node) && isValidCandidateBlock(node)) {
            out.push(node);
          }
        }
      } catch (_err) {
        // Fallback safely if node is detached
      }

      if (out.length < count && isShadow) {
        const all = getPageParagraphs(false);
        let idx = all.indexOf(el);
        const list = idx !== -1 ? all : getPageParagraphs(true);
        if (idx === -1) idx = list.indexOf(el);
        if (idx !== -1) {
          const step = direction >= 0 ? 1 : -1;
          for (let i = idx + step; i >= 0 && i < list.length && out.length < count; i += step) {
            if (!out.includes(list[i])) out.push(list[i]);
          }
        }
      }

      return out;
    }

    function parseCssColor(colorStr) {
      if (!colorStr || colorStr === 'transparent') return null;
      const match = String(colorStr).match(/rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/i);
      if (!match) return null;
      return {
        r: Number(match[1]),
        g: Number(match[2]),
        b: Number(match[3]),
        a: match[4] !== undefined ? Number(match[4]) : 1
      };
    }

    function detectElementTheme(el) {
      let cur = el;
      while (cur && cur.nodeType === Node.ELEMENT_NODE) {
        const style = window.getComputedStyle(cur);
        if (style) {
          const bg = parseCssColor(style.backgroundColor);
          if (bg && bg.a > 0.15) {
            const lum = 0.299 * bg.r + 0.587 * bg.g + 0.114 * bg.b;
            return lum < 140 ? 'dark' : 'light';
          }
        }
        cur = getLayoutParent(cur);
      }

      if (el && el.nodeType === Node.ELEMENT_NODE) {
        const textStyle = window.getComputedStyle(el);
        const fg = textStyle ? parseCssColor(textStyle.color) : null;
        if (fg) {
          const lum = 0.299 * fg.r + 0.587 * fg.g + 0.114 * fg.b;
          return lum > 150 ? 'dark' : 'light';
        }
      }
      return 'light';
    }

    function resolveBoxAnchor(el) {
      if (!el || el.nodeType !== Node.ELEMENT_NODE) return el;
      const tag = el.tagName.toLowerCase();

      if (el.id === 'content-text' || tag === 'yt-attributed-string' || tag === 'yt-formatted-string') {
        const ytExpander = el.closest('ytd-expander');
        if (ytExpander) return ytExpander;
      }

      let anchor = el;
      const baseText = extractCleanText(el);
      for (let depth = 0; depth < 3; depth++) {
        const parent = anchor.parentElement;
        if (!parent || parent === document.body || parent === document.documentElement) break;
        const pTag = parent.tagName.toLowerCase();

        if (pTag === 'h1' || pTag === 'h2' || pTag === 'h3' || pTag === 'h4' || pTag === 'h5' || pTag === 'h6') {
          anchor = parent;
          continue;
        }

        const pStyle = window.getComputedStyle(parent);
        const isClipping = Boolean(
          pStyle && (
            pStyle.overflow === 'hidden' ||
            pStyle.overflowY === 'hidden' ||
            pStyle.display === '-webkit-box' ||
            (pStyle.maxHeight && pStyle.maxHeight !== 'none')
          )
        );
        if (isClipping && extractCleanText(parent) === baseText) {
          anchor = parent;
          continue;
        }
        break;
      }

      return anchor;
    }

    function isStyleLineClamped(style) {
      if (!style) return false;
      const lc = style.webkitLineClamp || (style.getPropertyValue && style.getPropertyValue('-webkit-line-clamp')) || '';
      return Boolean(lc && lc !== 'none' && lc !== '0' && lc !== 'initial');
    }

    function isStyleClippedConstrained(style, maxFixedHeightPx) {
      if (!style) return false;
      const clipped = style.overflow === 'hidden' || style.overflowY === 'hidden' || style.overflow === 'clip' || style.overflowY === 'clip';
      if (!clipped && style.display !== '-webkit-box' && !isStyleLineClamped(style)) {
        return false;
      }
      if (isStyleLineClamped(style)) return true;
      if (style.maxHeight && style.maxHeight !== 'none') return true;
      const h = style.height && style.height !== 'auto' ? parseFloat(style.height) : 0;
      if (h > 0 && h < (maxFixedHeightPx || 160)) return true;
      return false;
    }

    function canSafelyInsertInline(anchor, el) {
      if (!anchor) return false;
      const parentNode = anchor.parentNode;
      const isShadowDirectChild = typeof ShadowRoot !== 'undefined' && parentNode instanceof ShadowRoot;
      const layoutParent = anchor.parentElement || (isShadowDirectChild ? parentNode.host : null);
      if (!layoutParent) return false;

      if (deepClosest(el || anchor, 'yt-lockup-view-model, ytd-reel-video-renderer, ytd-text-inline-expander')) {
        return false;
      }

      const elStyle = el && el !== anchor ? window.getComputedStyle(el) : null;
      if (elStyle && isStyleLineClamped(elStyle)) {
        return false;
      }

      const anchorStyle = window.getComputedStyle(anchor);
      if (anchorStyle) {
        if (anchorStyle.position === 'absolute' || anchorStyle.position === 'fixed' || anchorStyle.position === 'sticky') {
          return false;
        }
        if (isStyleLineClamped(anchorStyle)) {
          return false;
        }
        if (anchorStyle.display === 'inline' || anchorStyle.display === 'inline-block' || anchorStyle.display === 'inline-flex') {
          const tag = anchor.tagName.toLowerCase();
          if (tag === 'a' || tag === 'span') return false;
        }
        if (isStyleClippedConstrained(anchorStyle, 120)) {
          return false;
        }
      }

      const pStyle = window.getComputedStyle(layoutParent);
      if (pStyle) {
        const display = pStyle.display || '';
        const flexDir = pStyle.flexDirection || '';
        if (display === 'grid' || display === 'inline-grid' || display === 'table-row' || display === 'inline' || display === '-webkit-box') {
          return false;
        }
        if ((display === 'flex' || display === 'inline-flex') && !flexDir.startsWith('column')) {
          return false;
        }
        if (isStyleClippedConstrained(pStyle, 160)) {
          return false;
        }
      }

      const vw = window.innerWidth || 1024;
      const vh = window.innerHeight || 768;
      let anc = layoutParent;
      for (let depth = 0; depth < 4 && anc && anc !== document.body && anc !== document.documentElement; depth++) {
        const aStyle = window.getComputedStyle(anc);
        if (aStyle) {
          if (aStyle.position === 'absolute' || aStyle.position === 'fixed' || aStyle.position === 'sticky') {
            const aRect = anc.getBoundingClientRect();
            if (aRect.height < vh * 0.65 || aRect.width < vw * 0.75) {
              return false;
            }
          }
          if (isStyleClippedConstrained(aStyle, 160)) {
            return false;
          }
        }
        anc = getLayoutParent(anc);
      }

      return true;
    }

    function shouldUsePopoverFor(el) {
      const settings = getSettings();
      if (settings.displayMode === 'popover') return true;
      const anchor = resolveBoxAnchor(el);
      return !canSafelyInsertInline(anchor, el);
    }

    // Shadow-DOM aware selection extractor (handles Reddit Shreddit, Bilibili 4-level comments, and Light DOM)
    function extractSelectionFromEvent(ev, capturedPath) {
      const shadowRoots = [];
      const seenRoots = new Set();
      const addShadowRoot = (sr) => {
        if (sr && typeof ShadowRoot !== 'undefined' && sr instanceof ShadowRoot && !seenRoots.has(sr)) {
          seenRoots.add(sr);
          shadowRoots.push(sr);
        }
      };

      const path = Array.isArray(capturedPath) && capturedPath.length > 0
        ? capturedPath
        : (ev && typeof ev.composedPath === 'function' ? ev.composedPath() : []);
      for (let i = 0; i < path.length; i++) {
        addShadowRoot(path[i]);
      }

      // Also walk up getRootNode().host from deepest target in case path was synthetic/partial
      let walkNode = path.length > 0 ? path[0] : (ev ? ev.target : null);
      while (walkNode && typeof walkNode.getRootNode === 'function') {
        const rn = walkNode.getRootNode();
        if (typeof ShadowRoot !== 'undefined' && rn instanceof ShadowRoot) {
          addShadowRoot(rn);
          walkNode = rn.host;
        } else {
          break;
        }
      }

      // 1. Deepest ShadowRoot.getSelection() (supported in Chromium)
      for (let i = 0; i < shadowRoots.length; i++) {
        const sr = shadowRoots[i];
        if (typeof sr.getSelection === 'function') {
          try {
            const s = sr.getSelection();
            if (s && !s.isCollapsed && s.rangeCount > 0) {
              const text = normalizeText(s.toString());
              if (text) {
                const range = s.getRangeAt(0);
                return { text, range, commonAncestor: range.commonAncestorContainer };
              }
            }
          } catch (_e) {}
        }
      }

      // 2. window.getSelection() + getComposedRanges() MUST run BEFORE checking winSel.isCollapsed,
      // because Chromium retargets same-ShadowRoot selection endpoints to the host (making winSel.isCollapsed === true).
      const winSel = window.getSelection ? window.getSelection() : null;
      if (!winSel) return null;

      if (shadowRoots.length > 0 && typeof winSel.getComposedRanges === 'function') {
        try {
          let composed = null;
          try {
            composed = winSel.getComposedRanges({ shadowRoots });
          } catch (_e1) {
            composed = winSel.getComposedRanges(...shadowRoots);
          }
          if (Array.isArray(composed) && composed.length > 0) {
            const srRange = composed[0];
            if (srRange && !srRange.collapsed && srRange.startContainer && srRange.endContainer) {
              const liveRange = document.createRange();
              liveRange.setStart(srRange.startContainer, srRange.startOffset);
              liveRange.setEnd(srRange.endContainer, srRange.endOffset);
              const text = normalizeText(liveRange.toString() || winSel.toString());
              if (text) {
                return { text, range: liveRange, commonAncestor: liveRange.commonAncestorContainer };
              }
            }
          }
        } catch (_e) {}
      }

      if (!winSel.isCollapsed && winSel.rangeCount > 0) {
        const range = winSel.getRangeAt(0);
        const text = normalizeText(winSel.toString());
        if (text) {
          return { text, range, commonAncestor: range.commonAncestorContainer };
        }
      }

      return null;
    }

    return {
      NESTED_BLOCK_TAG_SET,
      getEventDeepTarget,
      deepClosest,
      getLayoutParent,
      ensureShadowStyle,
      isOwnNode,
      getPageLangHint,
      isElementVisible,
      extractCleanText,
      extractInlineCodeTokens,
      isMixedLeadDiv,
      isValidCandidateBlock,
      findTranslatableElement,
      findAdjacentCandidates,
      getPageParagraphs,
      getCachedParagraphs,
      resetCachedParagraphs,
      detectElementTheme,
      resolveBoxAnchor,
      canSafelyInsertInline,
      shouldUsePopoverFor,
      extractSelectionFromEvent
    };
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
