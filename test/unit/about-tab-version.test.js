// Settings -> About tab version display + global update status subscription.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadAboutJs(overrides = {}) {
    const versionEl = { textContent: '版本 --' };
    const statusEl = { textContent: '', classList: { add() {}, remove() {} } };
    const installBtn = { style: {}, addEventListener() {} };
    const checkBtn = { addEventListener() {} };
    const els = {
        'about-version': versionEl,
        'update-status': statusEl,
        'install-update-btn': installBtn,
        'check-update-btn': checkBtn
    };
    let pushStatus = null;
    let subCount = 0;
    const context = {
        window: {
            api: {
                getAppVersion: overrides.getAppVersion || (async () => '2.6.5'),
                onUpdateStatus: cb => { subCount += 1; pushStatus = cb; return () => { subCount -= 1; }; },
                checkForUpdates: overrides.checkForUpdates || (async () => ({ ok: true }))
            }
        },
        document: {
            readyState: 'complete',
            getElementById: id => els[id] || null,
            querySelector: () => null,
            addEventListener() {}
        },
        console,
        setTimeout
    };
    context.globalThis = context;
    vm.createContext(context);
    const code = fs.readFileSync(path.join(__dirname, '../../src/js/about.js'), 'utf8');
    vm.runInContext(code + '\nthis.__aboutTest = { initAboutEvents, refreshAboutVersion, openAbout, handleUpdateStatus, checkForUpdates };', context);
    return {
        api: context.__aboutTest,
        els,
        push: data => pushStatus && pushStatus(data),
        getSubCount: () => subCount
    };
}

describe('about.js inside Settings tabs', () => {
    test('initAboutEvents populates version immediately and subscribes update status globally once', async () => {
        const { api, els, push, getSubCount } = loadAboutJs();
        api.initAboutEvents();
        api.initAboutEvents(); // idempotent subscription
        await new Promise(r => setTimeout(r, 10));
        expect(els['about-version'].textContent).toBe('版本 2.6.5');
        expect(getSubCount()).toBe(1);

        // Direct tab entry (openAbout never called): live status events still update UI.
        push({ type: 'not-available' });
        expect(els['update-status'].textContent).toBe('当前已是最新版本');
        push({ type: 'available', version: '2.7.0' });
        expect(els['update-status'].textContent).toContain('2.7.0');
    });

    test('clicking tab refresh via refreshAboutVersion updates version without openAbout', async () => {
        let v = '2.6.5';
        const { api, els } = loadAboutJs({ getAppVersion: async () => v });
        await api.refreshAboutVersion();
        expect(els['about-version'].textContent).toBe('版本 2.6.5');
        v = '2.6.6';
        await api.refreshAboutVersion();
        expect(els['about-version'].textContent).toBe('版本 2.6.6');
    });
});
