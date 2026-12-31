// Window state persistence & restore logic (pure helpers, no Electron required).
'use strict';

const {
    sanitizeWindowState, resolveWindowStateForDisplays, captureWindowState, attachWindowStatePersistence
} = require('../../src/js/main/windowState');

const PRIMARY = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
const EXTERNAL = { workArea: { x: 1920, y: -200, width: 2560, height: 1400 } };

describe('windowState helpers', () => {
    test('no saved state returns default 1000x700 centered (no x/y) and not maximized', () => {
        expect(resolveWindowStateForDisplays(null, [PRIMARY])).toEqual({
            options: { width: 1000, height: 700 }, isMaximized: false
        });
        expect(resolveWindowStateForDisplays({ width: 'bad' }, [PRIMARY]).options).toEqual({ width: 1000, height: 700 });
    });

    test('valid saved position and size on current monitor restores exactly, including maximized flag', () => {
        const res = resolveWindowStateForDisplays({ x: 120, y: 64, width: 1280, height: 780, isMaximized: true }, [PRIMARY]);
        expect(res).toEqual({ options: { width: 1280, height: 780, x: 120, y: 64 }, isMaximized: true });
    });

    test('unplugged external monitor position falls back to centered default on remaining screen without offscreen x/y', () => {
        const res = resolveWindowStateForDisplays({ x: 2200, y: 0, width: 1200, height: 800, isMaximized: false }, [PRIMARY]);
        expect(res.options.x).toBeUndefined();
        expect(res.options.y).toBeUndefined();
        expect(res.options.width).toBe(1200);
        expect(res.options.height).toBe(800);
    });

    test('position on still-connected secondary monitor is preserved; partially offscreen bounds clamped into workArea', () => {
        const onExt = resolveWindowStateForDisplays({ x: 2100, y: 0, width: 1200, height: 800 }, [PRIMARY, EXTERNAL]);
        expect(onExt.options).toEqual({ x: 2100, y: 0, width: 1200, height: 800 });

        // Saved y very negative off top edge: clamp y into workArea top
        const clamped = resolveWindowStateForDisplays({ x: -300, y: -500, width: 1200, height: 800 }, [PRIMARY]);
        expect(clamped.options.x).toBe(0);
        expect(clamped.options.y).toBe(0);

        // Oversized width/height clamp to display workArea
        const big = resolveWindowStateForDisplays({ x: 0, y: 0, width: 5000, height: 4000 }, [PRIMARY]);
        expect(big.options.width).toBeLessThanOrEqual(PRIMARY.workArea.width);
        expect(big.options.height).toBeLessThanOrEqual(PRIMARY.workArea.height);
    });

    test('sanitizeWindowState rejects tiny/non-finite/oversized sizes and rounds valid integers', () => {
        expect(sanitizeWindowState({ width: 300, height: 700 })).toBeNull();
        expect(sanitizeWindowState({ width: NaN, height: 700 })).toBeNull();
        expect(sanitizeWindowState({ width: 1200.4, height: 800.2, x: 10.6, y: 20.4 })).toEqual({
            width: 1200, height: 800, x: 11, y: 20, isMaximized: false
        });
    });

    test('captureWindowState uses normal bounds when maximized and sets isMaximized flag', () => {
        const win = {
            isMaximized: () => true,
            getNormalBounds: () => ({ x: 50, y: 40, width: 1100, height: 720 }),
            getBounds: () => ({ x: 0, y: 0, width: 1920, height: 1040 })
        };
        expect(captureWindowState(win)).toEqual({ width: 1100, height: 720, x: 50, y: 40, isMaximized: true });
        expect(captureWindowState(null)).toBeNull();
        expect(captureWindowState({ getBounds: () => ({ width: 0, height: 0 }) })).toBeNull();
    });

    test('persistence debounces move/resize and flushes immediately on close/hide/maximize', () => {
        jest.useFakeTimers();
        try {
            const handlers = {};
            let bounds = { x: 10, y: 20, width: 1000, height: 700 };
            const win = {
                on: (ev, fn) => { handlers[ev] = fn; },
                removeListener: jest.fn(),
                getNormalBounds: () => ({ ...bounds }),
                getBounds: () => ({ ...bounds }),
                isMaximized: () => false,
                isDestroyed: () => false
            };
            const saved = [];
            const p = attachWindowStatePersistence(win, s => saved.push(s), { debounceMs: 300 });
            handlers.move(); bounds = { x: 15, y: 20, width: 1000, height: 700 };
            jest.advanceTimersByTime(100);
            handlers.resize(); bounds = { x: 15, y: 20, width: 1120, height: 740 };
            expect(saved).toHaveLength(0);
            jest.advanceTimersByTime(300);
            expect(saved).toHaveLength(1);
            expect(saved[0]).toMatchObject({ x: 15, width: 1120, height: 740 });

            bounds = { x: 30, y: 30, width: 1200, height: 800 };
            handlers.close();
            expect(saved).toHaveLength(2);
            expect(saved[1].width).toBe(1200);

            p.dispose();
            expect(win.removeListener).toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });
});
