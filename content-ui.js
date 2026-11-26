/* global FocusFlowCore */
(function (root) {
  'use strict';

  const ns = root.__FocusFlowModules = root.__FocusFlowModules || {};

  ns.createUi = function createUi(core, deps) {
    const {
      normalizeText,
      hashText,
      formatLocalTranslatorError
    } = core;

    const {
      dom,
      localAi,
      getSettings,
      isActiveOnPage,
      scheduler,
      onTriggerFocus,
      onSetEnabled,
      onUpdateSettings,
      onClearTimersForClose,
      queryGlobalCache,
      writeGlobalCache,
      requestBackgroundSelection
    } = deps;

    const elToBox = new WeakMap();
    const anchorToBox = new WeakMap();
    const activeCancelByEl = new WeakMap();
    let dismissedEls = new WeakSet();
    const activeBoxes = new Set();

    let highlightedEl = null;
    let popoverEl = null;
    let popoverScrollRaf = 0;
    let popoverLeaveTimer = null;
    let selBtnEl = null;
    let selCardEl = null;
    let selCancelFn = null;
    let hudEl = null;
    let hudCollapsed = false;
    let toastTimer = null;

    function clearHighlight() {
      if (highlightedEl) {
        highlightedEl.classList.remove('ft-hover-target');
        highlightedEl = null;
      }
    }

    function setHighlight(el) {
      if (highlightedEl === el) return;
      clearHighlight();
      if (el) {
        dom.ensureShadowStyle(el);
        el.classList.add('ft-hover-target');
        highlightedEl = el;
      }
    }

    function setBadgeWithPulse(badge, labelText) {
      const dot = document.createElement('span');
      dot.className = 'ft-pulse-dot';
      const label = document.createElement('span');
      label.textContent = labelText;
      badge.replaceChildren(dot, label);
    }

    function attachBoxEventIsolation(box) {
      const stopOnly = (ev) => {
        ev.stopPropagation();
      };
      box.addEventListener('mousedown', stopOnly);
      box.addEventListener('pointerdown', stopOnly);
      box.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (dom.deepClosest(box, 'a')) {
          ev.preventDefault();
        }
      });
    }

    function copyTextToClipboard(text) {
      if (!text) return Promise.resolve(false);
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        return navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopy(text));
      }
      return Promise.resolve(fallbackCopy(text));
    }

    function fallbackCopy(text) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        return ok;
      } catch (_err) {
        return false;
      }
    }

    function isMinimalStyle() {
      const s = getSettings();
      return s && s.boxStyle === 'minimal';
    }

    function applyBoxStyleClasses(box) {
      if (!box || !box.classList) return;
      box.classList.toggle('ft-style-minimal', isMinimalStyle());
    }

    function applyBoxStyleToAll() {
      const minimal = isMinimalStyle();
      for (const box of activeBoxes) {
        if (box && box.classList) {
          box.classList.toggle('ft-style-minimal', minimal);
        }
      }
      if (popoverEl && popoverEl.classList) {
        popoverEl.classList.toggle('ft-style-minimal', minimal);
      }
    }

    function isPopoverVisible() {
      return Boolean(
        popoverEl &&
        popoverEl.isConnected &&
        !popoverEl.classList.contains('ft-hidden') &&
        popoverEl.style.display !== 'none'
      );
    }

    function clearPopoverLeaveTimer() {
      if (popoverLeaveTimer) {
        clearTimeout(popoverLeaveTimer);
        popoverLeaveTimer = null;
      }
    }

    function hidePopover() {
      clearPopoverLeaveTimer();
      if (popoverEl) {
        popoverEl.classList.add('ft-hidden');
        popoverEl.style.setProperty('display', 'none', 'important');
        popoverEl._ftTargetEl = null;
      }
    }

    function hasPendingAuthorizeBtn(box) {
      if (!box) return false;
      return Boolean(box.querySelector('.ft-action-btn'));
    }

    function isNodeInsideTarget(node, targetEl) {
      if (!node || !targetEl) return false;
      if (node === targetEl) return true;
      try {
        if (targetEl.contains(node)) return true;
      } catch (_e) {}
      let cur = node;
      while (cur) {
        if (cur === targetEl) return true;
        cur = cur.parentNode || (cur.host ? cur.host : null);
      }
      return false;
    }

    function handlePopoverMouseMove(deepTarget) {
      if (!isPopoverVisible()) return;
      const inPopover = Boolean(deepTarget && dom.deepClosest(deepTarget, '.ft-popover'));
      const inAnchor = Boolean(deepTarget && popoverEl._ftTargetEl && isNodeInsideTarget(deepTarget, popoverEl._ftTargetEl));
      if (inPopover || inAnchor) {
        clearPopoverLeaveTimer();
        return;
      }
      // Do not auto-hide on mouse-leave while authorize button is waiting for user click or actively downloading
      if (hasPendingAuthorizeBtn(popoverEl)) {
        clearPopoverLeaveTimer();
        return;
      }
      if (!popoverLeaveTimer) {
        popoverLeaveTimer = setTimeout(() => {
          popoverLeaveTimer = null;
          if (isPopoverVisible() && !hasPendingAuthorizeBtn(popoverEl)) {
            hidePopover();
          }
        }, 450);
      }
    }

    function positionPopover(box, anchorEl) {
      if (!box) return;
      if (!anchorEl || !anchorEl.isConnected) {
        hidePopover();
        return;
      }
      const rect = anchorEl.getBoundingClientRect();
      const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
      const vh = window.innerHeight || document.documentElement.clientHeight || 768;

      if ((rect.width === 0 && rect.height === 0) || rect.bottom < 0 || rect.top > vh) {
        hidePopover();
        return;
      }

      const boxWidth = Math.min(460, vw - 24);
      const left = Math.max(12, Math.min(rect.left, vw - boxWidth - 12));

      box.style.left = `${Math.round(left)}px`;
      const spaceBelow = vh - rect.bottom;
      if (spaceBelow < 170 && rect.top > 170) {
        box.style.top = '';
        box.style.bottom = `${Math.round(vh - rect.top + 8)}px`;
      } else {
        box.style.bottom = '';
        box.style.top = `${Math.round(Math.min(vh - 60, Math.max(12, rect.bottom + 8)))}px`;
      }
    }

    function getOrCreatePopover(el) {
      clearPopoverLeaveTimer();
      const theme = dom.detectElementTheme(el);
      if (!popoverEl || !popoverEl.isConnected) {
        const box = document.createElement('div');
        box.className = `ft-translation-box ft-popover ${theme === 'dark' ? 'ft-theme-dark' : 'ft-theme-light'}`;
        applyBoxStyleClasses(box);
        box.setAttribute('data-focusflow-box', 'true');
        attachBoxEventIsolation(box);

        const header = document.createElement('div');
        header.className = 'ft-translation-header';

        const badge = document.createElement('span');
        badge.className = 'ft-translation-badge ft-badge-loading';
        setBadgeWithPulse(badge, '正在翻译...');

        const actions = document.createElement('span');
        actions.className = 'ft-box-actions';

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'ft-box-btn';
        copyBtn.title = '复制译文';
        copyBtn.textContent = '复制';
        copyBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const content = box._ftCurrentText || '';
          if (!content) return;
          copyTextToClipboard(content).then((ok) => {
            if (!ok) return;
            copyBtn.textContent = '已复制';
            setTimeout(() => {
              copyBtn.textContent = '复制';
            }, 1200);
          });
        });

        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'ft-box-btn';
        retryBtn.title = '重新翻译此段';
        retryBtn.textContent = '重翻';
        retryBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const targetEl = box._ftTargetEl;
          if (!targetEl) return;
          const elText = dom.extractCleanText(targetEl);
          if (elText) scheduler.invalidate(elText);
          dismissedEls.delete(targetEl);
          onTriggerFocus(targetEl, { force: true });
        });

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'ft-close-btn';
        closeBtn.title = '关闭浮卡 (Esc)';
        closeBtn.textContent = '×';
        closeBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const targetEl = box._ftTargetEl;
          if (targetEl) {
            dismissedEls.add(targetEl);
            const cancelFn = activeCancelByEl.get(targetEl);
            if (typeof cancelFn === 'function') {
              cancelFn();
              activeCancelByEl.delete(targetEl);
            }
          }
          hidePopover();
        });

        actions.appendChild(copyBtn);
        actions.appendChild(retryBtn);
        actions.appendChild(closeBtn);
        header.appendChild(badge);
        header.appendChild(actions);

        const textNode = document.createElement('span');
        textNode.className = 'ft-translation-text';

        box.appendChild(header);
        box.appendChild(textNode);
        box._ftRefs = { header, badge, textEl: textNode };
        box._ftVisualStatus = 'loading';
        document.body.appendChild(box);
        popoverEl = box;
      }

      popoverEl.classList.remove('ft-hidden');
      popoverEl.classList.toggle('ft-theme-dark', theme === 'dark');
      popoverEl.classList.toggle('ft-theme-light', theme !== 'dark');
      applyBoxStyleClasses(popoverEl);
      popoverEl.style.setProperty('display', 'block', 'important');
      popoverEl._ftTargetEl = el;
      positionPopover(popoverEl, el);
      return popoverEl;
    }

    function clearAllBoxes() {
      for (const box of activeBoxes) {
        if (box && box.parentNode) {
          box.parentNode.removeChild(box);
        }
      }
      activeBoxes.clear();
      hidePopover();
    }

    function removeOtherBoxes(keepBox) {
      for (const box of Array.from(activeBoxes)) {
        if (box !== keepBox) {
          if (box.parentNode) box.parentNode.removeChild(box);
          activeBoxes.delete(box);
        }
      }
    }

    // Focus-only anti-thrash guard: compensates scroll position when removing boxes above the hovered element
    function removeOtherBoxesCompensated(keepBox, focusEl) {
      const beforeTop = focusEl && focusEl.isConnected ? focusEl.getBoundingClientRect().top : null;
      removeOtherBoxes(keepBox);
      if (beforeTop !== null && focusEl && focusEl.isConnected) {
        const afterTop = focusEl.getBoundingClientRect().top;
        const deltaY = afterTop - beforeTop;
        if (Math.abs(deltaY) > 4) {
          try {
            window.scrollBy(0, deltaY);
          } catch (_e) {}
          return true;
        }
      }
      return false;
    }

    function createOrGetBox(el) {
      const anchor = dom.resolveBoxAnchor(el);
      let box = elToBox.get(el) || anchorToBox.get(anchor);
      if ((!box || !box.isConnected) && anchor && anchor.nextElementSibling &&
          anchor.nextElementSibling.classList && anchor.nextElementSibling.classList.contains('ft-translation-box')) {
        box = anchor.nextElementSibling;
      }
      const theme = dom.detectElementTheme(el);
      if (box && box.isConnected) {
        box.classList.toggle('ft-theme-dark', theme === 'dark');
        box.classList.toggle('ft-theme-light', theme !== 'dark');
        applyBoxStyleClasses(box);
        elToBox.set(el, box);
        anchorToBox.set(anchor, box);
        return box;
      }

      box = document.createElement('div');
      box.className = `ft-translation-box ${theme === 'dark' ? 'ft-theme-dark' : 'ft-theme-light'}`;
      applyBoxStyleClasses(box);
      box.setAttribute('data-focusflow-box', 'true');
      attachBoxEventIsolation(box);

      const header = document.createElement('div');
      header.className = 'ft-translation-header';

      const badge = document.createElement('span');
      badge.className = 'ft-translation-badge ft-badge-loading';
      setBadgeWithPulse(badge, '正在翻译...');

      const actions = document.createElement('span');
      actions.className = 'ft-box-actions';

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'ft-box-btn';
      copyBtn.title = '复制译文';
      copyBtn.textContent = '复制';
      copyBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const content = box._ftCurrentText || '';
        if (!content) return;
        copyTextToClipboard(content).then((ok) => {
          if (!ok) return;
          copyBtn.textContent = '已复制';
          setTimeout(() => {
            copyBtn.textContent = '复制';
          }, 1200);
        });
      });

      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'ft-box-btn';
      retryBtn.title = '重新翻译此段';
      retryBtn.textContent = '重翻';
      retryBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const elText = dom.extractCleanText(el);
        if (elText) {
          scheduler.invalidate(elText);
        }
        dismissedEls.delete(el);
        onTriggerFocus(el, { force: true });
      });

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'ft-close-btn';
      closeBtn.title = '关闭此段译文';
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        dismissedEls.add(el);
        const cancelFn = activeCancelByEl.get(el);
        if (typeof cancelFn === 'function') {
          cancelFn();
          activeCancelByEl.delete(el);
        }
        if (typeof onClearTimersForClose === 'function') {
          onClearTimersForClose();
        }
        if (box.parentNode) box.parentNode.removeChild(box);
        activeBoxes.delete(box);
      });

      actions.appendChild(copyBtn);
      actions.appendChild(retryBtn);
      actions.appendChild(closeBtn);

      header.appendChild(badge);
      header.appendChild(actions);

      const textNode = document.createElement('span');
      textNode.className = 'ft-translation-text';

      box.appendChild(header);
      box.appendChild(textNode);

      const anchorTag = anchor.tagName.toLowerCase();
      const isLiftedAnchor = anchor !== el;
      const appendInside = !isLiftedAnchor && (
        anchorTag === 'li' || anchorTag === 'td' || anchorTag === 'dd' || anchorTag === 'dt' || anchorTag === 'summary'
      );

      if (isLiftedAnchor) {
        anchor.insertAdjacentElement('afterend', box);
      } else if (dom.isMixedLeadDiv(el)) {
        let firstNestedBlock = null;
        for (let i = 0; i < el.children.length; i++) {
          if (dom.NESTED_BLOCK_TAG_SET.has(el.children[i].tagName)) {
            firstNestedBlock = el.children[i];
            break;
          }
        }
        if (firstNestedBlock) {
          firstNestedBlock.insertAdjacentElement('beforebegin', box);
        } else {
          el.appendChild(box);
        }
      } else if (appendInside) {
        el.appendChild(box);
      } else {
        anchor.insertAdjacentElement('afterend', box);
      }

      dom.ensureShadowStyle(anchor);
      box._ftRefs = { header, badge, textEl: textNode };
      box._ftVisualStatus = 'loading';
      elToBox.set(el, box);
      anchorToBox.set(anchor, box);
      activeBoxes.add(box);
      return box;
    }

    function createLocalAuthorizeButton({
      sourceLanguage,
      targetLanguage,
      availabilityStatus,
      isStillValid,
      onAuthorized,
      onError
    }) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ft-action-btn';
      const defaultLabel = availabilityStatus === 'downloading'
        ? '点击查看/授权下载本地离线语言包'
        : '点击授权下载本地离线语言包';
      btn.textContent = defaultLabel;

      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        if (typeof self === 'undefined' || !('Translator' in self)) return;

        btn.disabled = true;
        btn.textContent = '正在下载并初始化本地模型...';

        localAi.startAuthorizedDownload({
          sourceLanguage,
          targetLanguage,
          onProgress: (pct) => {
            if (typeof isStillValid === 'function' && !isStillValid()) return;
            if (btn.isConnected) {
              btn.textContent = `正在下载本地语言包 ${pct}%...`;
            }
          }
        })
          .then(() => {
            if (typeof isStillValid === 'function' && !isStillValid()) return;
            if (typeof onAuthorized === 'function') {
              onAuthorized();
            }
          })
          .catch((err) => {
            if (typeof isStillValid === 'function' && !isStillValid()) return;
            btn.disabled = false;
            btn.textContent = defaultLabel;
            const mapped = formatLocalTranslatorError(err, sourceLanguage, targetLanguage, navigator.userAgent);
            if (typeof onError === 'function') {
              onError(mapped, err);
            }
          });
      });

      return btn;
    }

    function renderBoxState(box, state, sourceEl) {
      const refs = box._ftRefs || {
        header: box.querySelector('.ft-translation-header'),
        badge: box.querySelector('.ft-translation-badge'),
        textEl: box.querySelector('.ft-translation-text')
      };
      const { header, badge, textEl } = refs;
      if (!header || !badge || !textEl) return;

      if (state.status === 'streaming' && box._ftVisualStatus === 'streaming') {
        box._ftCurrentText = state.text || '';
        textEl.textContent = box._ftCurrentText;
        return;
      }

      const oldActionBtn = box.querySelector('.ft-action-btn');
      if (oldActionBtn && oldActionBtn.parentNode) {
        oldActionBtn.parentNode.removeChild(oldActionBtn);
      }

      box._ftVisualStatus = state.status;

      if (state.status === 'loading') {
        header.style.display = 'flex';
        badge.style.visibility = 'visible';
        badge.className = 'ft-translation-badge ft-badge-loading';
        setBadgeWithPulse(badge, '正在翻译...');
        box._ftCurrentText = state.text || '';
        textEl.textContent = box._ftCurrentText;
        return;
      }

      if (state.status === 'draft') {
        header.style.display = 'flex';
        badge.style.visibility = 'visible';
        badge.className = 'ft-translation-badge ft-badge-hit';
        setBadgeWithPulse(badge, '⚡ 端侧秒出 · AI 精修中...');
        box._ftCurrentText = state.text || '';
        textEl.textContent = box._ftCurrentText;
        return;
      }

      if (state.status === 'streaming') {
        header.style.display = 'flex';
        badge.style.visibility = 'visible';
        badge.className = 'ft-translation-badge ft-badge-stream';
        setBadgeWithPulse(badge, '流式翻译中...');
        box._ftCurrentText = state.text || '';
        textEl.textContent = box._ftCurrentText;
        return;
      }

      if (state.status === 'done') {
        box._ftCurrentText = state.text || '';
        textEl.textContent = box._ftCurrentText;
        const settings = getSettings();
        if (!settings.showMetrics) {
          header.style.display = 'flex';
          badge.style.visibility = 'hidden';
        } else {
          header.style.display = 'flex';
          badge.style.visibility = 'visible';
          if (state.cacheHit) {
            badge.className = 'ft-translation-badge ft-badge-hit';
            badge.textContent = '⚡ 预翻命中 · 0ms';
          } else if (state.globalCacheHit) {
            badge.className = 'ft-translation-badge ft-badge-hit';
            badge.textContent = '💾 全局缓存 · 0 tok';
          } else if (state.inFlightHit) {
            badge.className = 'ft-translation-badge ft-badge-hit';
            badge.textContent = `⚡ 预翻接力 · ${state.elapsedMs}ms`;
          } else {
            badge.className = 'ft-translation-badge ft-badge-stream';
            badge.textContent = `✨ ${state.elapsedMs}ms`;
          }
        }
        return;
      }

      if (state.status === 'error') {
        header.style.display = 'flex';
        badge.style.visibility = 'visible';
        badge.className = 'ft-translation-badge ft-badge-error';
        badge.textContent = '翻译失败';
        textEl.textContent = state.error || '发生未知错误';

        if (state.needsUserGesture && state.sourceLanguage && state.targetLanguage && typeof self !== 'undefined' && 'Translator' in self) {
          const expectedKey = box.dataset.ftKey || '';
          const btn = createLocalAuthorizeButton({
            sourceLanguage: state.sourceLanguage,
            targetLanguage: state.targetLanguage,
            availabilityStatus: state.availabilityStatus,
            isStillValid: () => Boolean(box.isConnected && box.dataset.ftKey === expectedKey),
            onAuthorized: () => {
              if (sourceEl && sourceEl.isConnected) {
                onTriggerFocus(sourceEl, { force: true });
              }
            },
            onError: (mappedMsg) => {
              textEl.textContent = mappedMsg;
            }
          });
          box.appendChild(btn);
        }
      }
    }

    function formatTokens(n) {
      if (n >= 1000) {
        return `${(n / 1000).toFixed(1)}k`;
      }
      return String(n);
    }

    function makeStrong(text) {
      const el = document.createElement('strong');
      el.textContent = String(text);
      return el;
    }

    function showToast(message) {
      const existing = document.querySelector('.ft-toast');
      if (existing && existing.parentNode) {
        existing.parentNode.removeChild(existing);
      }
      if (toastTimer) clearTimeout(toastTimer);

      const toast = document.createElement('div');
      toast.className = 'ft-toast';
      toast.textContent = message;
      document.body.appendChild(toast);

      toastTimer = setTimeout(() => {
        if (toast.parentNode) toast.parentNode.removeChild(toast);
      }, 2000);
    }

    function updateHud() {
      if (window !== window.top) return;
      const settings = getSettings();
      if (!isActiveOnPage() || settings.hudPosition === 'hidden') {
        if (hudEl && hudEl.parentNode) {
          hudEl.parentNode.removeChild(hudEl);
          hudEl = null;
        }
        return;
      }
      const stats = scheduler.getStats();
      if (stats.focusCount === 0 && !hudEl) return;

      if (!hudEl) {
        hudEl = document.createElement('div');
        hudEl.className = 'ft-hud';
        document.body.appendChild(hudEl);
      }

      const posClass = settings.hudPosition === 'bottom_left' ? ' ft-hud-left' : '';
      const cachedCount = dom.getCachedParagraphs().length;
      const total = cachedCount > 0 ? cachedCount : Math.max(stats.focusCount * 3, 10);
      const savedPct = Math.max(0, Math.min(99, Math.round((1 - stats.apiCalls / total) * 100)));

      if (hudCollapsed) {
        hudEl.className = `ft-hud ft-hud-collapsed${posClass}`;

        const logo = document.createElement('span');
        logo.className = 'ft-hud-logo';
        logo.textContent = '⚡';

        const expandBtn = document.createElement('button');
        expandBtn.type = 'button';
        expandBtn.className = 'ft-hud-btn';
        expandBtn.textContent = `指译 (${stats.focusCount})`;
        expandBtn.addEventListener('click', () => {
          hudCollapsed = false;
          updateHud();
        });

        hudEl.replaceChildren(logo, expandBtn);
        return;
      }

      hudEl.className = `ft-hud${posClass}`;

      const logo = document.createElement('span');
      logo.className = 'ft-hud-logo';
      logo.textContent = '⚡';

      const statsSpan = document.createElement('span');
      statsSpan.className = 'ft-hud-stats';
      if (stats.totalTokens > 0) {
        const tokPrefix = stats.usageExact ? '' : '~';
        statsSpan.replaceChildren(
          document.createTextNode('已读 '),
          makeStrong(stats.focusCount),
          document.createTextNode(' 段 · 预翻命中 '),
          makeStrong(stats.prefetchHits),
          document.createTextNode(' 次 · '),
          makeStrong(`${tokPrefix}${formatTokens(stats.totalTokens)}`),
          document.createTextNode(' tok')
        );
        statsSpan.title = `输入 ${stats.promptTokens} / 输出 ${stats.completionTokens} tokens · 省去整页约 ${savedPct}%`;
      } else {
        statsSpan.replaceChildren(
          document.createTextNode('已读 '),
          makeStrong(stats.focusCount),
          document.createTextNode(' 段 · 预翻命中 '),
          makeStrong(stats.prefetchHits),
          document.createTextNode(' 次 · 省去整页约 '),
          makeStrong(`${savedPct}%`)
        );
        statsSpan.title = '';
      }

      const actions = document.createElement('span');
      actions.className = 'ft-hud-actions';

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'ft-hud-btn';
      toggleBtn.textContent = settings.enabled ? '暂停' : '开启';
      toggleBtn.addEventListener('click', () => {
        onSetEnabled(!settings.enabled);
      });

      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'ft-hud-btn';
      clearBtn.textContent = '清除';
      clearBtn.addEventListener('click', () => {
        clearAllBoxes();
        clearHighlight();
      });

      const collapseBtn = document.createElement('button');
      collapseBtn.type = 'button';
      collapseBtn.className = 'ft-hud-btn';
      collapseBtn.textContent = '收起';
      collapseBtn.addEventListener('click', () => {
        hudCollapsed = true;
        updateHud();
      });

      const hideBtn = document.createElement('button');
      hideBtn.type = 'button';
      hideBtn.className = 'ft-hud-btn';
      hideBtn.title = '隐藏浮条（可在插件弹窗恢复）';
      hideBtn.textContent = '隐藏';
      hideBtn.addEventListener('click', () => {
        onUpdateSettings({ hudPosition: 'hidden' });
        showToast('页面浮条已隐藏，可在插件弹窗「页面浮条」中恢复');
      });

      actions.appendChild(toggleBtn);
      actions.appendChild(clearBtn);
      actions.appendChild(collapseBtn);
      actions.appendChild(hideBtn);

      hudEl.replaceChildren(logo, statsSpan, actions);
    }

    function removeSelectionBtn() {
      if (selBtnEl && selBtnEl.parentNode) {
        selBtnEl.parentNode.removeChild(selBtnEl);
        selBtnEl = null;
      }
    }

    function clearSelectionUi() {
      if (typeof selCancelFn === 'function') {
        selCancelFn();
        selCancelFn = null;
      }
      removeSelectionBtn();
      if (selCardEl && selCardEl.parentNode) {
        selCardEl.parentNode.removeChild(selCardEl);
        selCardEl = null;
      }
    }

    function showSelectionButton(selText, surroundingText, rect, anchorEl) {
      clearSelectionUi();
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ft-sel-btn';
      btn.textContent = '⚡ 释义';
      const vw = window.innerWidth || 1024;
      const vh = window.innerHeight || 768;
      btn.style.left = `${Math.round(Math.max(12, Math.min(rect.right - 32, vw - 86)))}px`;
      btn.style.top = `${Math.round(Math.max(12, Math.min(rect.bottom + 6, vh - 40)))}px`;
      btn.addEventListener('mousedown', (e) => e.stopPropagation());
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        runSelectionExplain(selText, surroundingText, rect, anchorEl);
      });
      document.body.appendChild(btn);
      selBtnEl = btn;
    }

    function runSelectionExplain(selText, surroundingText, anchorRect, anchorEl) {
      clearSelectionUi();

      const settings = getSettings();
      const theme = anchorEl ? dom.detectElementTheme(anchorEl) : 'light';
      const card = document.createElement('div');
      card.className = `ft-sel-card ${theme === 'dark' ? 'ft-theme-dark' : 'ft-theme-light'}`;
      attachBoxEventIsolation(card);

      const header = document.createElement('div');
      header.className = 'ft-translation-header';

      const badge = document.createElement('span');
      badge.className = 'ft-translation-badge ft-badge-loading';
      setBadgeWithPulse(badge, '语境释义中...');

      const actions = document.createElement('span');
      actions.className = 'ft-box-actions';

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'ft-box-btn';
      copyBtn.textContent = '复制';
      copyBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const txt = card._ftExplainText || '';
        if (!txt) return;
        copyTextToClipboard(txt).then((ok) => {
          if (!ok) return;
          copyBtn.textContent = '已复制';
          setTimeout(() => { copyBtn.textContent = '复制'; }, 1200);
        });
      });

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'ft-close-btn';
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        clearSelectionUi();
      });

      actions.appendChild(copyBtn);
      actions.appendChild(closeBtn);
      header.appendChild(badge);
      header.appendChild(actions);

      const quote = document.createElement('span');
      quote.className = 'ft-sel-quote';
      quote.textContent = selText.length > 80 ? `${selText.slice(0, 80)}…` : selText;

      const body = document.createElement('span');
      body.className = 'ft-translation-text';
      body.textContent = '';

      card.appendChild(header);
      card.appendChild(quote);
      card.appendChild(body);
      document.body.appendChild(card);
      selCardEl = card;

      const vw = window.innerWidth || 1024;
      const vh = window.innerHeight || 768;
      const cardW = Math.min(380, vw - 24);
      const left = Math.max(12, Math.min(anchorRect.left, vw - cardW - 12));
      card.style.left = `${Math.round(left)}px`;
      if (vh - anchorRect.bottom < 160 && anchorRect.top > 160) {
        card.style.bottom = `${Math.round(vh - anchorRect.top + 8)}px`;
      } else {
        card.style.top = `${Math.round(Math.min(vh - 60, Math.max(12, anchorRect.bottom + 8)))}px`;
      }

      const startedAt = Date.now();
      const finishSuccess = (out, cacheHit) => {
        selCancelFn = null;
        const oldBtn = card.querySelector('.ft-action-btn');
        if (oldBtn && oldBtn.parentNode) oldBtn.parentNode.removeChild(oldBtn);
        card._ftExplainText = out;
        body.textContent = out;
        if (cacheHit) {
          badge.className = 'ft-translation-badge ft-badge-hit';
          badge.textContent = '💾 缓存命中 · 0ms';
        } else {
          badge.className = 'ft-translation-badge ft-badge-stream';
          badge.textContent = `✨ ${Math.max(1, Date.now() - startedAt)}ms`;
        }
      };
      const finishError = (msg, errObj) => {
        selCancelFn = null;
        const oldBtn = card.querySelector('.ft-action-btn');
        if (oldBtn && oldBtn.parentNode) oldBtn.parentNode.removeChild(oldBtn);
        badge.className = 'ft-translation-badge ft-badge-error';
        badge.textContent = '释义失败';
        body.textContent = msg || '请求失败';

        if (errObj && errObj.needsUserGesture && errObj.sourceLanguage && errObj.targetLanguage && typeof self !== 'undefined' && 'Translator' in self) {
          const authBtn = createLocalAuthorizeButton({
            sourceLanguage: errObj.sourceLanguage,
            targetLanguage: errObj.targetLanguage,
            availabilityStatus: errObj.availabilityStatus,
            isStillValid: () => Boolean(selCardEl === card && card.isConnected),
            onAuthorized: () => {
              runSelectionExplain(selText, surroundingText, anchorRect, anchorEl);
            },
            onError: (mappedMsg) => {
              body.textContent = mappedMsg;
            }
          });
          card.appendChild(authBtn);
        }
      };

      if (settings.provider === 'chrome_local') {
        let cancelled = false;
        selCancelFn = () => { cancelled = true; };
        const selCacheKey = hashText(`sel|${settings.targetLang || 'zh-CN'}|chrome_local|${normalizeText(selText)}`);
        const selCodeTokens = anchorEl ? dom.extractInlineCodeTokens(anchorEl) : null;

        (async () => {
          const cached = await queryGlobalCache(selCacheKey);
          if (cancelled) return;
          if (cached) {
            finishSuccess(cached, true);
            return;
          }
          const res = await localAi.translateChromeLocal(selText, settings.targetLang, {
            hintText: surroundingText,
            codeTokens: selCodeTokens,
            onDownloadProgress: (pct) => {
              if (!cancelled && selCardEl === card && card.isConnected) {
                setBadgeWithPulse(badge, `下载离线包 ${pct}%...`);
              }
            }
          });
          if (cancelled) return;
          if (res) {
            writeGlobalCache(selCacheKey, res);
          }
          finishSuccess(res, false);
        })().catch((err) => {
          if (cancelled) return;
          if (err && err.isSameLanguage) {
            finishSuccess(selText, false);
            return;
          }
          finishError(err && err.message, err);
        });
        return;
      }

      selCancelFn = requestBackgroundSelection({
        text: selText,
        prevContext: surroundingText || '',
        onDelta: (d, full) => {
          card._ftExplainText = full;
          body.textContent = full;
        },
        onComplete: (full) => finishSuccess(full, false),
        onError: (err) => finishError(err && err.message, err)
      });
    }

    // Capture-phase scroll listener handles BOTH window scroll AND inner scrollers (Live Chat, Shorts drawer, Twitch)
    document.addEventListener(
      'scroll',
      (ev) => {
        if (selBtnEl) {
          removeSelectionBtn();
        }
        if (selCardEl) {
          const scrollInsideCard = Boolean(
            ev && ev.target && (ev.target === selCardEl || (selCardEl.contains && selCardEl.contains(ev.target)))
          );
          if (!scrollInsideCard) {
            clearSelectionUi();
          }
        }
        if (!isPopoverVisible() || !popoverEl._ftTargetEl) return;
        if (popoverScrollRaf) return;
        popoverScrollRaf = window.requestAnimationFrame(() => {
          popoverScrollRaf = 0;
          if (isPopoverVisible() && popoverEl._ftTargetEl) {
            positionPopover(popoverEl, popoverEl._ftTargetEl);
          }
        });
      },
      { capture: true, passive: true }
    );

    // Click-outside closes floating popover and selection UI
    document.addEventListener('mousedown', (ev) => {
      const deepTarget = dom.getEventDeepTarget(ev);
      if (isPopoverVisible()) {
        const inPopover = Boolean(deepTarget && dom.deepClosest(deepTarget, '.ft-popover'));
        const inAnchor = Boolean(deepTarget && popoverEl._ftTargetEl && isNodeInsideTarget(deepTarget, popoverEl._ftTargetEl));
        if (!inPopover && !inAnchor) {
          hidePopover();
        }
      }
      if (deepTarget && dom.deepClosest(deepTarget, '.ft-sel-btn, .ft-sel-card')) return;
      if (selBtnEl || selCardEl) {
        clearSelectionUi();
      }
    });

    function resetDismissed() {
      dismissedEls = new WeakSet();
    }

    return {
      elToBox,
      activeCancelByEl,
      activeBoxes,
      getDismissedEls: () => dismissedEls,
      resetDismissed,
      getPopoverEl: () => popoverEl,
      isPopoverVisible,
      hidePopover,
      getOrCreatePopover,
      handlePopoverMouseMove,
      clearHighlight,
      setHighlight,
      clearAllBoxes,
      removeOtherBoxesCompensated,
      createOrGetBox,
      renderBoxState,
      applyBoxStyleToAll,
      updateHud,
      showToast,
      clearSelectionUi,
      showSelectionButton,
      runSelectionExplain
    };
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
