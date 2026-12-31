// Reusable hover/focus exclamation ("!") info tooltip.
// Usage: <button type="button" class="ui-hint-trigger" data-hint="纯文本说明">!</button>
//    or  <button type="button" class="ui-hint-trigger" data-hint-source="elId1,elId2">!</button>
// A single fixed-position bubble on document.body avoids clipping by scrollable
// modal/panel containers and stays above modal z-indexes.
(function (root) {
    'use strict';

    const BUBBLE_ID = 'ui-hint-tooltip';
    const TRIGGER_SELECTOR = '.ui-hint-trigger';
    const VIEWPORT_MARGIN = 10;
    const ANCHOR_GAP = 8;
    const HIDE_DELAY_MS = 140;

    // Pure positioning helper: horizontally centered on trigger (clamped into
    // viewport), prefers below trigger and flips above when bottom space is tight.
    function computeTooltipPosition(triggerRect, tipSize, viewport) {
        const vw = Math.max(1, Number(viewport && viewport.width) || 800);
        const vh = Math.max(1, Number(viewport && viewport.height) || 600);
        const tipW = Math.max(0, Number(tipSize && tipSize.width) || 0);
        const tipH = Math.max(0, Number(tipSize && tipSize.height) || 0);
        const minX = VIEWPORT_MARGIN;
        const maxX = Math.max(minX, vw - tipW - VIEWPORT_MARGIN);
        const minY = VIEWPORT_MARGIN;
        const maxY = Math.max(minY, vh - tipH - VIEWPORT_MARGIN);

        const centerX = (Number(triggerRect.left) || 0) + (Number(triggerRect.width) || 0) / 2;
        const left = Math.min(maxX, Math.max(minX, centerX - tipW / 2));

        const belowTop = (Number(triggerRect.bottom) || 0) + ANCHOR_GAP;
        const aboveTop = (Number(triggerRect.top) || 0) - tipH - ANCHOR_GAP;
        let top = belowTop;
        if (belowTop + tipH > vh - VIEWPORT_MARGIN) {
            if (aboveTop >= minY) top = aboveTop;
            else top = Math.min(maxY, Math.max(minY, belowTop));
        } else {
            top = Math.min(maxY, Math.max(minY, top));
        }
        return { left: Math.round(left), top: Math.round(top) };
    }

    let bubble = null;
    let activeTrigger = null;
    let pinned = false;
    let hideTimer = null;

    function ensureBubble() {
        if (bubble && bubble.isConnected !== false) return bubble;
        if (typeof document === 'undefined' || !document.createElement) return null;
        bubble = document.createElement('div');
        bubble.id = BUBBLE_ID;
        bubble.className = 'ui-hint-bubble';
        bubble.setAttribute('role', 'tooltip');
        bubble.hidden = true;
        bubble.addEventListener('mouseover', () => { clearHideTimer(); });
        bubble.addEventListener('mouseout', (e) => {
            const to = e.relatedTarget;
            if (to && bubble.contains(to)) return;
            if (activeTrigger && to && activeTrigger.contains(to)) return;
            scheduleHide();
        });
        (document.body || document.documentElement).appendChild(bubble);
        return bubble;
    }

    function clearHideTimer() {
        if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
    }

    function restoreAria() {
        if (activeTrigger) {
            const prev = activeTrigger.getAttribute('data-ui-hint-prev-desc');
            if (prev !== null && prev !== undefined) {
                if (prev) activeTrigger.setAttribute('aria-describedby', prev);
                else activeTrigger.removeAttribute('aria-describedby');
                activeTrigger.removeAttribute('data-ui-hint-prev-desc');
            }
        }
    }

    function hideHintTooltip() {
        clearHideTimer();
        if (bubble) bubble.hidden = true;
        restoreAria();
        activeTrigger = null;
        pinned = false;
    }

    function scheduleHide() {
        clearHideTimer();
        if (pinned) return;
        hideTimer = setTimeout(() => { hideTimer = null; hideHintTooltip(); }, HIDE_DELAY_MS);
    }

    function fillContent(el, trigger) {
        const src = trigger.getAttribute('data-hint-source');
        if (src) {
            const parts = [];
            src.split(',').map(s => s.trim()).filter(Boolean).forEach(id => {
                const node = document.getElementById(id);
                if (!node) return;
                // textContent-based live nodes (e.g. skills-roots) have escaped innerHTML;
                // static authored source nodes keep their <code>/<strong> markup.
                const html = (node.innerHTML || '').trim();
                if (html) parts.push(html);
            });
            el.innerHTML = parts.join('<div class="ui-hint-divider"></div>');
            el.classList.remove('ui-hint-plain');
        } else {
            el.textContent = trigger.getAttribute('data-hint') || '';
            el.classList.add('ui-hint-plain');
        }
    }

    function positionBubble() {
        if (!bubble || bubble.hidden || !activeTrigger || !activeTrigger.isConnected) return;
        const tRect = activeTrigger.getBoundingClientRect();
        if (tRect.width === 0 && tRect.height === 0) { hideHintTooltip(); return; }
        // Temporarily measure natural size at left:0/top:0 before final placement
        bubble.style.left = '0px';
        bubble.style.top = '0px';
        const bRect = bubble.getBoundingClientRect();
        const pos = computeTooltipPosition(tRect, { width: bRect.width, height: bRect.height }, {
            width: window.innerWidth || document.documentElement.clientWidth || 800,
            height: window.innerHeight || document.documentElement.clientHeight || 600
        });
        bubble.style.left = pos.left + 'px';
        bubble.style.top = pos.top + 'px';
    }

    function showHintTooltip(trigger, isPinned) {
        if (!trigger || typeof document === 'undefined') return;
        const el = ensureBubble();
        if (!el) return;
        clearHideTimer();
        if (activeTrigger && activeTrigger !== trigger) restoreAria();
        activeTrigger = trigger;
        pinned = isPinned === true;

        if (!activeTrigger.hasAttribute('data-ui-hint-prev-desc')) {
            activeTrigger.setAttribute('data-ui-hint-prev-desc', activeTrigger.getAttribute('aria-describedby') || '');
        }
        activeTrigger.setAttribute('aria-describedby', BUBBLE_ID);

        fillContent(el, trigger);
        el.hidden = false;
        positionBubble();
    }

    function closestTrigger(node) {
        if (!node || typeof node.closest !== 'function') return null;
        return node.closest(TRIGGER_SELECTOR);
    }

    function isInsideTriggerOrBubble(node) {
        if (!node || typeof node.closest !== 'function') return false;
        if (node.closest(TRIGGER_SELECTOR)) return true;
        return !!(bubble && bubble.contains(node));
    }

    function bindEvents() {
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function' || document.__uiHintsBound) return;
        document.__uiHintsBound = true;
        ensureBubble();

        document.addEventListener('mouseover', (e) => {
            const t = closestTrigger(e.target);
            if (t) { showHintTooltip(t, pinned && activeTrigger === t); return; }
            if (bubble && bubble.contains(e.target)) clearHideTimer();
        });

        document.addEventListener('mouseout', (e) => {
            if (!activeTrigger || (bubble && bubble.hidden)) return;
            const fromTrigger = activeTrigger.contains(e.target);
            const fromBubble = bubble && bubble.contains(e.target);
            if (!fromTrigger && !fromBubble) return;
            if (isInsideTriggerOrBubble(e.relatedTarget)) return;
            scheduleHide();
        });

        document.addEventListener('focusin', (e) => {
            const t = closestTrigger(e.target);
            if (t) showHintTooltip(t, false);
        });

        document.addEventListener('focusout', (e) => {
            const t = closestTrigger(e.target);
            if (!t) return;
            if (e.relatedTarget && (t.contains(e.relatedTarget) || (bubble && bubble.contains(e.relatedTarget)))) return;
            scheduleHide();
        });

        document.addEventListener('click', (e) => {
            const t = closestTrigger(e.target);
            if (t) {
                // Never toggle a wrapping label checkbox or submit a form on "!" click.
                e.preventDefault();
                e.stopPropagation();
                if (activeTrigger === t && !bubble.hidden && pinned) hideHintTooltip();
                else showHintTooltip(t, true);
                return;
            }
            if (bubble && !bubble.hidden && !(bubble.contains(e.target))) hideHintTooltip();
        });

        // Capture-phase on window so other modal/menu handlers stopping propagation
        // cannot leave a floating hint tooltip stranded; never stops the event itself.
        window.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' || e.keyCode === 27) hideHintTooltip();
        }, true);

        window.addEventListener('scroll', () => {
            if (!bubble || bubble.hidden) return;
            if (!activeTrigger || !activeTrigger.isConnected || activeTrigger.getClientRects().length === 0) hideHintTooltip();
            else positionBubble();
        }, true);

        window.addEventListener('resize', () => {
            if (!bubble || bubble.hidden) return;
            positionBubble();
        });
    }

    root.UiHints = { computeTooltipPosition, showHintTooltip, hideHintTooltip };
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = root.UiHints;
    }
    if (typeof document !== 'undefined' && document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindEvents);
        document.addEventListener('readystatechange', () => { if (document.body) ensureBubble(); });
    } else {
        bindEvents();
    }
})(typeof window !== 'undefined' ? window : globalThis);
