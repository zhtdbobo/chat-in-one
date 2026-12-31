// Persist and restore main window size, position and maximized state.
// Pure helpers take `displays` explicitly so unit tests need no Electron screen.
'use strict';

const STORE_KEY = 'windowBounds';
const DEFAULT_WIDTH = 1000;
const DEFAULT_HEIGHT = 700;
const MIN_WIDTH = 640;
const MIN_HEIGHT = 420;
const MAX_DIM = 10000;
// Minimum visible overlap (px) required with some display's workArea to trust
// the saved (x, y); otherwise fall back to centered placement on a current screen.
const MIN_VISIBLE_X = 80;
const MIN_VISIBLE_Y = 40;

function isFiniteNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
}

function sanitizeWindowState(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const width = Number(raw.width);
    const height = Number(raw.height);
    if (!isFiniteNum(width) || !isFiniteNum(height)) return null;
    if (width < MIN_WIDTH || height < MIN_HEIGHT || width > MAX_DIM || height > MAX_DIM) return null;
    const out = {
        width: Math.round(width),
        height: Math.round(height),
        isMaximized: raw.isMaximized === true
    };
    if (isFiniteNum(Number(raw.x)) && isFiniteNum(Number(raw.y))) {
        out.x = Math.round(Number(raw.x));
        out.y = Math.round(Number(raw.y));
    }
    return out;
}

function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
}

// Given saved state and current displays ([{ workArea: {x,y,width,height} }]),
// returns { options: {width,height,x?,y?}, isMaximized } safe to pass to BrowserWindow.
function resolveWindowStateForDisplays(savedRaw, displays = []) {
    const saved = sanitizeWindowState(savedRaw);
    if (!saved) return { options: { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT }, isMaximized: false };

    const list = (Array.isArray(displays) ? displays : []).filter(d => d && d.workArea && isFiniteNum(d.workArea.width) && isFiniteNum(d.workArea.height));
    if (!list.length || typeof saved.x !== 'number' || typeof saved.y !== 'number') {
        // No display info or no saved position: keep size bounded if we can, omit x/y so OS centers it.
        const wa = list.length ? list[0].workArea : null;
        return {
            options: {
                width: wa ? Math.min(saved.width, Math.max(MIN_WIDTH, Math.round(wa.width))) : saved.width,
                height: wa ? Math.min(saved.height, Math.max(MIN_HEIGHT, Math.round(wa.height))) : saved.height
            },
            isMaximized: saved.isMaximized
        };
    }

    // Pick the display with the largest visible overlap with the saved rectangle.
    const left = saved.x, right = saved.x + saved.width;
    const top = saved.y, bottom = saved.y + saved.height;
    let bestDisplay = null;
    let bestOverlapArea = -1;
    for (const d of list) {
        const wa = d.workArea;
        const ox = Math.max(0, Math.min(right, wa.x + wa.width) - Math.max(left, wa.x));
        const oy = Math.max(0, Math.min(bottom, wa.y + wa.height) - Math.max(top, wa.y));
        const overlapX = ox, overlapY = oy;
        if (overlapX >= MIN_VISIBLE_X && overlapY >= MIN_VISIBLE_Y && ox * oy > bestOverlapArea) {
            bestOverlapArea = ox * oy;
            bestDisplay = d;
        }
    }

    if (!bestDisplay) {
        // External monitor unplugged or resolution shrank beyond reach: center on primary
        // display while keeping size within its workArea.
        const primary = list[0].workArea;
        return {
            options: {
                width: clamp(saved.width, MIN_WIDTH, Math.max(MIN_WIDTH, Math.round(primary.width))),
                height: clamp(saved.height, MIN_HEIGHT, Math.max(MIN_HEIGHT, Math.round(primary.height)))
            },
            isMaximized: saved.isMaximized
        };
    }

    const wa = bestDisplay.workArea;
    const width = clamp(saved.width, MIN_WIDTH, Math.max(MIN_WIDTH, Math.round(wa.width)));
    const height = clamp(saved.height, MIN_HEIGHT, Math.max(MIN_HEIGHT, Math.round(wa.height)));
    const x = clamp(saved.x, Math.round(wa.x), Math.round(wa.x + wa.width) - width);
    const y = clamp(saved.y, Math.round(wa.y), Math.round(wa.y + wa.height) - height);
    return { options: { width, height, x, y }, isMaximized: saved.isMaximized };
}

// Capture normal (unmaximized) bounds plus maximized flag from a BrowserWindow.
function captureWindowState(win) {
    if (!win || typeof win !== 'object') return null;
    try {
        if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return null;
        let isMaximized = false;
        if (typeof win.isMaximized === 'function') {
            try { isMaximized = !!win.isMaximized(); } catch (_) { isMaximized = false; }
        }
        let bounds = null;
        // getNormalBounds() returns pre-maximize/pre-minimize restore size+position
        if (typeof win.getNormalBounds === 'function') {
            try { bounds = win.getNormalBounds(); } catch (_) { bounds = null; }
        }
        if ((!bounds || !isFiniteNum(bounds.width) || !isFiniteNum(bounds.height)) && typeof win.getBounds === 'function') {
            bounds = win.getBounds();
        }
        if (!bounds || !isFiniteNum(bounds.width) || !isFiniteNum(bounds.height) || bounds.width <= 0 || bounds.height <= 0) return null;
        const state = {
            width: Math.round(bounds.width),
            height: Math.round(bounds.height),
            isMaximized
        };
        if (isFiniteNum(bounds.x) && isFiniteNum(bounds.y)) {
            state.x = Math.round(bounds.x);
            state.y = Math.round(bounds.y);
        }
        return sanitizeWindowState(state);
    } catch (_) {
        return null;
    }
}

// Attaches debounced move/resize persistence + immediate save on maximize/
// unmaximize/close/hide. Returns { flush, dispose }.
function attachWindowStatePersistence(win, saveFn, options = {}) {
    const delayMs = Number.isFinite(options.debounceMs) ? options.debounceMs : 300;
    let timer = null;
    let disposed = false;

    const flush = () => {
        if (timer) { clearTimeout(timer); timer = null; }
        const state = captureWindowState(win);
        if (state && typeof saveFn === 'function') {
            try { saveFn(state); } catch (_) {}
        }
    };
    const schedule = () => {
        if (disposed) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(flush, delayMs);
        if (timer && typeof timer.unref === 'function') timer.unref();
    };

    if (!win || typeof win.on !== 'function') return { flush: () => {}, dispose: () => {} };
    const handlers = {
        move: schedule,
        resize: schedule,
        maximize: flush,
        unmaximize: flush,
        close: flush,
        hide: flush,
        closed: () => { if (timer) clearTimeout(timer); timer = null; }
    };
    for (const [ev, fn] of Object.entries(handlers)) win.on(ev, fn);

    return {
        flush,
        dispose: () => {
            disposed = true;
            if (timer) clearTimeout(timer);
            timer = null;
            if (typeof win.removeListener === 'function') {
                for (const [ev, fn] of Object.entries(handlers)) {
                    try { win.removeListener(ev, fn); } catch (_) {}
                }
            }
        }
    };
}

module.exports = {
    STORE_KEY, DEFAULT_WIDTH, DEFAULT_HEIGHT,
    sanitizeWindowState, resolveWindowStateForDisplays,
    captureWindowState, attachWindowStatePersistence
};
