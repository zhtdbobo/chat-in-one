// DSH-style live responsive layout for the session environment card and sidebars.
// Mirrors DSH's dsh-client-ui-session-panel dock-probe model and columns.ts:
//   - Env card docks ONLY when its 348px end gutter fits beside the chat content
//     width (panel 300 + clear 40 + edge 8), never squeezing the transcript.
//   - When room is insufficient it hides (not docks); manual toggle opens a
//     temporary overlay that closes on Esc/outside click or when room returns.
//   - ResizeObserver (rAF-throttled) re-evaluates live on window/sidebar resize.
//   - Left sidebar auto-collapses below 1024px (0-width track; narrow manual
//     toggle override cleared only when crossing the 1024 breakpoint), and below
//     768px becomes an overlay drawer (0 track width).

(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.StartupLayout = api;
})(typeof window !== 'undefined' ? window : globalThis, function createResponsiveLayout() {
    const METRICS = Object.freeze({
        panelMinWidth: 300,
        panelClear: 40,
        panelEdge: 8,
        reserve: 348, // 40 + 8 + 300 (DSH SessionPanel end reserve)
        sideClearance: 32, // two 16px clearances from DSH end-reserve-max
        contentMin: 680, // DSH --dsh-chat-content-width-resolved floor
        contentMax: 880,
        contentRatio: 0.64,
        centerMin: 400, // DSH CENTER_MIN
        rightMin: 300, // DSH RIGHTBAR_MIN
        autoCollapse: 1024, // DSH SIDEBAR_AUTO_COLLAPSE
        drawerBreak: 768 // DSH SIDEBAR_DRAWER_BREAKPOINT
    });

    function contentWidthForColumn(colWidth) {
        const c = Number(colWidth) || 0;
        return Math.min(METRICS.contentMax, Math.max(METRICS.contentMin, c * METRICS.contentRatio));
    }

    // Equivalent to DSH's dock probe width >= 1px:
    // colWidth - contentWidth - 32 - 348 >= 0  (threshold exactly colWidth >= 1060px).
    function envDockFits(colWidth) {
        const c = Number(colWidth) || 0;
        return c - contentWidthForColumn(c) - METRICS.sideClearance - METRICS.reserve >= -1e-6;
    }

    function rightPanelTrackFits(viewport, leftTrack, rightWidth = METRICS.rightMin) {
        const v = Number(viewport) || 0;
        const l = Number(leftTrack) || 0;
        const r = Number(rightWidth) || METRICS.rightMin;
        return v - l - METRICS.centerMin >= r;
    }

    // Port of DSH visibility.ts presentationOf().
    function presentationOf(fits, visibility, currentChatId) {
        if (fits) return visibility.pinned ? 'docked' : 'hidden';
        return (visibility.overlayChatId && visibility.overlayChatId === currentChatId) ? 'overlay' : 'hidden';
    }

    function computeLayout(opts = {}) {
        const viewport = Math.max(0, Number(opts.viewport) || 0);
        const leftPrefWidth = Math.max(180, Number(opts.leftPrefWidth) || 220);
        const rightWidth = Math.max(METRICS.rightMin, Number(opts.rightWidth) || 300);
        const currentChatId = opts.currentChatId || null;
        const narrow = viewport < METRICS.autoCollapse;
        const drawerMode = viewport < METRICS.drawerBreak;
        const leftVisible = narrow ? !!opts.narrowExpanded : opts.leftPrefVisible !== false;
        const leftTrack = (leftVisible && !drawerMode) ? leftPrefWidth : 0;
        const rightTrackAllowed = !!opts.rightWantedOpen && rightPanelTrackFits(viewport, leftTrack, rightWidth);
        const rightEffectiveWidth = rightTrackAllowed ? rightWidth : 0;
        const colWidth = Math.max(0, viewport - leftTrack - rightEffectiveWidth);
        const fits = envDockFits(colWidth);
        const presentation = presentationOf(fits, { pinned: opts.envPinned !== false, overlayChatId: opts.envOverlayChatId || null }, currentChatId);
        return { narrow, drawerMode, leftVisible, leftTrack, rightTrackAllowed, rightEffectiveWidth, colWidth, fits, presentation };
    }

    // ---------------- Browser live controller ----------------
    const ctrl = {
        inited: false, envPinned: true, envOverlayChatId: null, narrowExpanded: false,
        lastViewport: null, lastFits: false, lastLayout: null, applying: false,
        rafId: null, leftPrefWidth: 220
    };

    function readState() {
        let currentChatId = null;
        try { if (typeof state !== 'undefined') currentChatId = state.currentChatId; } catch (_) {}
        return currentChatId;
    }

    function isInsideMenuOrControl(target) {
        if (!target) return false;
        if (target.closest && (target.closest('.env-tasks-card') || target.closest('#env-panel-toggle-btn') || target.closest('#left-sidebar-restore-btn') || target.closest('#sidebar') || target.closest('[role="menu"]'))) return true;
        return false;
    }

    function recompute() {
        if (typeof document === 'undefined') return;
        if (ctrl.applying) return;
        ctrl.applying = true;
        try {
            const frame = document.querySelector('.app-container') || document.body;
            const vw = frame ? frame.getBoundingClientRect().width : 0;
            const viewport = vw > 0 ? vw : window.innerWidth;

            if (ctrl.lastViewport !== null && ((ctrl.lastViewport < METRICS.autoCollapse) !== (viewport < METRICS.autoCollapse))) {
                // DSH stores.ts: crossing the breakpoint drops narrowExpanded override.
                ctrl.narrowExpanded = false;
            }
            ctrl.lastViewport = viewport;

            const sidebarEl = document.getElementById('sidebar');
            if (sidebarEl && getComputedStyle(sidebarEl).display !== 'none') {
                const w = sidebarEl.getBoundingClientRect().width;
                if (w > 120) ctrl.leftPrefWidth = w;
            }

            const currentChatId = readState();
            if (ctrl.envOverlayChatId && ctrl.envOverlayChatId !== currentChatId) ctrl.envOverlayChatId = null;

            const panel = window.RightSidebarPanel || null;
            const aside = document.getElementById('right-sidebar');
            const rightWanted = panel ? !!panel.open : !!(aside && !aside.hidden);
            const rsRect = aside && !aside.hidden ? aside.getBoundingClientRect().width : 0;

            const envEl = document.getElementById('env-tasks-card');
            // Probe fit must not depend on whether env reserve is currently applied.
            // Measure available column width from viewport geometry (deterministic).
            const layout = computeLayout({
                viewport,
                leftPrefWidth: ctrl.leftPrefWidth,
                leftPrefVisible: true,
                narrowExpanded: ctrl.narrowExpanded,
                rightWantedOpen: rightWanted,
                rightWidth: rsRect >= 250 ? rsRect : 300,
                envPinned: ctrl.envPinned,
                envOverlayChatId: ctrl.envOverlayChatId,
                currentChatId
            });

            // Overlay closes automatically once room to dock returns (DSH behavior).
            if (layout.fits && ctrl.envOverlayChatId) ctrl.envOverlayChatId = null;

            if (document.body) {
                document.body.classList.toggle('lp-narrow-window', layout.narrow);
                document.body.classList.toggle('lp-hide-left-sidebar', !layout.leftVisible);
                document.body.classList.toggle('lp-left-drawer-open', !!(layout.drawerMode && layout.leftVisible));
            }

            if (panel) {
                panel._spaceSuppressed = !layout.rightTrackAllowed;
                if (typeof panel.applyVisibility === 'function') panel.applyVisibility();
            } else if (aside) {
                aside.hidden = !layout.rightTrackAllowed;
            }

            if (window.DshWidgets && typeof window.DshWidgets.setEnvPresentation === 'function') {
                window.DshWidgets.setEnvPresentation(layout.presentation);
            }

            const envBtn = document.getElementById('env-panel-toggle-btn');
            if (envBtn) {
                const shown = layout.presentation !== 'hidden';
                envBtn.setAttribute('aria-expanded', shown ? 'true' : 'false');
                envBtn.classList.toggle('active', shown);
            }
            const restoreBtn = document.getElementById('left-sidebar-restore-btn');
            if (restoreBtn) restoreBtn.setAttribute('aria-expanded', layout.leftVisible ? 'true' : 'false');

            ctrl.lastFits = layout.fits;
            ctrl.lastLayout = layout;
        } finally {
            ctrl.applying = false;
        }
    }

    function scheduleRecompute() {
        if (typeof window === 'undefined' || typeof requestAnimationFrame !== 'function') { recompute(); return; }
        if (ctrl.rafId !== null) return;
        ctrl.rafId = requestAnimationFrame(() => { ctrl.rafId = null; recompute(); });
    }

    function toggleEnvPanel() {
        if (!ctrl.lastLayout) recompute();
        const cid = readState();
        if (!cid) return;
        if (ctrl.lastFits) {
            ctrl.envPinned = !ctrl.envPinned;
            try { localStorage.setItem('lightpilot.envPanelPinned', ctrl.envPinned ? 'true' : 'false'); } catch (_) {}
            ctrl.envOverlayChatId = null;
        } else {
            ctrl.envOverlayChatId = (ctrl.envOverlayChatId === cid) ? null : cid;
        }
        recompute();
    }

    function initBrowser() {
        if (typeof document === 'undefined' || ctrl.inited) return;
        ctrl.inited = true;
        try {
            const stored = localStorage.getItem('lightpilot.envPanelPinned');
            ctrl.envPinned = stored !== 'false'; // DSH default: docked preference is on unless explicitly false
        } catch (_) {}

        const restoreBtn = document.getElementById('left-sidebar-restore-btn');
        if (restoreBtn && !restoreBtn.dataset.bound) {
            restoreBtn.dataset.bound = '1';
            restoreBtn.addEventListener('click', e => {
                e.stopPropagation();
                if (ctrl.lastLayout && ctrl.lastLayout.narrow) {
                    ctrl.narrowExpanded = !ctrl.narrowExpanded;
                    recompute();
                } else {
                    document.body.classList.remove('lp-hide-left-sidebar');
                }
            });
        }

        const envBtn = document.getElementById('env-panel-toggle-btn');
        if (envBtn && !envBtn.dataset.bound) {
            envBtn.dataset.bound = '1';
            envBtn.addEventListener('click', e => { e.stopPropagation(); toggleEnvPanel(); });
        }

        document.addEventListener('pointerdown', e => {
            // Overlay or drawer closes on outside pointerdown (toggle & panel & menus count as inside)
            const target = e.target;
            if (ctrl.envOverlayChatId && !(target && target.closest && target.closest('.env-tasks-card')) && !(target && target.closest && (target.closest('#env-panel-toggle-btn') || target.closest('[role="menu"]')))) {
                ctrl.envOverlayChatId = null;
                recompute();
                return;
            }
            if (document.body && document.body.classList.contains('lp-left-drawer-open') && !isInsideMenuOrControl(target)) {
                ctrl.narrowExpanded = false;
                recompute();
            }
        }, true);

        document.addEventListener('keydown', e => {
            if (e.key !== 'Escape') return;
            if (ctrl.envOverlayChatId || (document.body && document.body.classList.contains('lp-left-drawer-open'))) {
                ctrl.envOverlayChatId = null;
                ctrl.narrowExpanded = false;
                recompute();
            }
        });

        if (typeof ResizeObserver !== 'undefined') {
            const ro = new ResizeObserver(() => scheduleRecompute());
            const frame = document.querySelector('.app-container');
            if (frame) ro.observe(frame);
            const sidebarEl = document.getElementById('sidebar');
            if (sidebarEl) ro.observe(sidebarEl);
            const chatArea = document.querySelector('.chat-area');
            if (chatArea) ro.observe(chatArea);
        }
        window.addEventListener('resize', scheduleRecompute);

        // First measure now; one rAF follow-up after initial layout/chat render settles.
        recompute();
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => recompute());
    }

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initBrowser);
        else setTimeout(initBrowser, 0);
    }

    return {
        METRICS,
        contentWidthForColumn,
        envDockFits,
        rightPanelTrackFits,
        presentationOf,
        computeLayout,
        recompute,
        toggleEnvPanel,
        initBrowser
    };
});
