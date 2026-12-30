'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const StartupLayout = require('../../src/js/startupLayout');

describe('DSH-style gutter-fit environment card & sidebar layout rules', () => {
    test('env dock probe threshold matches DSH 348px reserve + content width formula (fits at colWidth >= 1060)', () => {
        expect(StartupLayout.envDockFits(1059)).toBe(false);
        expect(StartupLayout.envDockFits(1060)).toBe(true);
        expect(StartupLayout.envDockFits(938)).toBe(false); // screenshot case (~1188px window - 250px left sidebar)
        expect(StartupLayout.METRICS.reserve).toBe(348);
    });

    test('presentationOf mirrors DSH: docks when fits & pinned, hidden when no room unless overlay open for current chat', () => {
        expect(StartupLayout.presentationOf(true, { pinned: true }, 'c1')).toBe('docked');
        expect(StartupLayout.presentationOf(true, { pinned: false }, 'c1')).toBe('hidden');
        expect(StartupLayout.presentationOf(false, { pinned: true }, 'c1')).toBe('hidden');
        expect(StartupLayout.presentationOf(false, { pinned: true, overlayChatId: 'c1' }, 'c1')).toBe('overlay');
        expect(StartupLayout.presentationOf(false, { pinned: true, overlayChatId: 'c1' }, 'c2')).toBe('hidden');
    });

    test('computeLayout: screenshot case hides env card with no margin; narrow <1024 hides left unless narrowExpanded; <768 drawer uses 0 track', () => {
        const smallShot = StartupLayout.computeLayout({ viewport: 1188, leftPrefWidth: 250, rightWantedOpen: false, envPinned: true, currentChatId: 'c1' });
        expect(smallShot.narrow).toBe(false);
        expect(smallShot.leftVisible).toBe(true);
        expect(smallShot.fits).toBe(false);
        expect(smallShot.presentation).toBe('hidden'); // env card NOT shown; chat keeps full column

        const narrow = StartupLayout.computeLayout({ viewport: 980, leftPrefWidth: 220, rightWantedOpen: false, envPinned: true, narrowExpanded: false, currentChatId: 'c1' });
        expect(narrow.leftVisible).toBe(false);
        expect(narrow.leftTrack).toBe(0);
        const narrowManual = StartupLayout.computeLayout({ viewport: 980, leftPrefWidth: 220, narrowExpanded: true, currentChatId: 'c1' });
        expect(narrowManual.leftVisible).toBe(true);
        expect(narrowManual.leftTrack).toBe(220);

        const drawer = StartupLayout.computeLayout({ viewport: 740, leftPrefWidth: 220, narrowExpanded: true, currentChatId: 'c1' });
        expect(drawer.drawerMode).toBe(true);
        expect(drawer.leftTrack).toBe(0); // overlays, never squeezes chat

        // Right panel drops its track before center falls below CENTER_MIN=400 (rightbar >=300 needs viewport-left >=700)
        expect(StartupLayout.rightPanelTrackFits(700, 220)).toBe(false); // 700-220-400=80 < 300
        expect(StartupLayout.rightPanelTrackFits(1050, 220)).toBe(true); // 1050-220-400=430 >= 300
    });
});

describe('session-level subagent quick switch (default off, never touches global settings)', () => {
    function loadSessionStatsVm(chats, currentChatId, settingsSubEnabled) {
        const elements = new Map();
        const makeEl = id => ({
            id, checked: false, disabled: false, textContent: '', title: '',
            dataset: {}, attrs: {},
            classList: { _s: new Set(), toggle(c, on) { if (on) this._s.add(c); else this._s.delete(c); }, contains(c) { return this._s.has(c); } },
            setAttribute(k, v) { this.attrs[k] = String(v); }
        });
        const document = {
            readyState: 'complete',
            addEventListener() {},
            getElementById(id) { if (!elements.has(id)) elements.set(id, makeEl(id)); return elements.get(id); },
            querySelectorAll() { return []; },
            querySelector() { return null; }
        };
        let saveChatsCalls = 0;
        let saveSettingsCalls = 0;
        const notices = [];
        const ctx = {
            window: null, globalThis: null, document, console,
            setTimeout: () => 0, setInterval: () => 0, clearInterval() {},
            state: {
                chats, currentChatId,
                settings: { agent: { subagents: { enabled: settingsSubEnabled, maxConcurrent: 2, maxSubagentsPerRun: 4 } } }
            },
            saveChats: async () => { saveChatsCalls++; return true; },
            showNotification: (msg) => { notices.push(msg); },
            SessionStats: undefined
        };
        ctx.window = ctx;
        ctx.window.api = { saveChats: async () => { saveChatsCalls++; return true; }, saveSettings: async () => { saveSettingsCalls++; return { ok: true }; } };
        vm.createContext(ctx);
        const code = fs.readFileSync(path.join(__dirname, '../../src/js/sessionStats.js'), 'utf8');
        vm.runInContext(code, ctx);
        return { ctx, els: elements, getSaveChats: () => saveChatsCalls, getSaveSettings: () => saveSettingsCalls, notices };
    }

    test('default off even when global setting is true; toggling only affects current chat and saves chats not settings', async () => {
        const chatA = { id: 'a', title: 'A', messages: [] };
        const chatB = { id: 'b', title: 'B', messages: [] };
        const h = loadSessionStatsVm([chatA, chatB], 'a', true); // global enabled true on purpose

        h.ctx.syncSubagentQuickToggle();
        expect(h.els.get('model-dd-subagent-check').checked).toBe(false); // default off per chat
        expect(h.els.get('subagent-quick-toggle').attrs['aria-pressed']).toBe('false');
        expect(h.els.get('model-dd-subagent-meta').textContent).toContain('仅当前会话');

        await h.ctx.toggleSubagentQuickEnabled();
        expect(chatA.subagentsEnabled).toBe(true);
        expect(chatB.subagentsEnabled).toBeUndefined();
        expect(h.ctx.state.settings.agent.subagents.enabled).toBe(true); // global untouched
        expect(h.getSaveSettings()).toBe(0);
        expect(h.getSaveChats()).toBeGreaterThanOrEqual(1);
        expect(h.els.get('model-dd-subagent-check').checked).toBe(true);

        // Switch to chat B -> off; switch back to chat A -> on
        h.ctx.state.currentChatId = 'b';
        h.ctx.syncSubagentQuickToggle();
        expect(h.els.get('model-dd-subagent-check').checked).toBe(false);
        h.ctx.state.currentChatId = 'a';
        h.ctx.syncSubagentQuickToggle();
        expect(h.els.get('model-dd-subagent-check').checked).toBe(true);

        // Toggle off chat A
        await h.ctx.toggleSubagentQuickEnabled();
        expect(chatA.subagentsEnabled).toBe(false);
        expect(h.ctx.state.settings.agent.subagents.enabled).toBe(true);
    });
});
