// Settings -> About tab version display + global update status subscription.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadAboutJs(overrides = {}) {
    const versionEl = { textContent: '版本 --' };
    const statusEl = { textContent: '', classList: { add() {}, remove() {} } };
    const installBtn = { style: {}, dataset: {}, disabled: false, addEventListener(ev, fn) { this._click = fn; } };
    const checkBtn = { dataset: {}, addEventListener() {} };
    const downloadBtn = { style: {}, dataset: {}, disabled: false, innerHTML: '', addEventListener(ev, fn) { this._click = fn; } };
    const progressWrap = { style: {} };
    const progressBar = { style: {} };
    const els = {
        'about-version': versionEl,
        'update-status': statusEl,
        'install-update-btn': installBtn,
        'check-update-btn': checkBtn,
        'about-download-btn': downloadBtn,
        'about-update-progress-wrap': progressWrap,
        'about-update-progress-bar': progressBar
    };
    let pushStatus = null;
    let subCount = 0;
    const context = {
    window: {
            api: {
                getAppVersion: overrides.getAppVersion || (async () => '2.6.5'),
                onUpdateStatus: cb => { subCount += 1; pushStatus = cb; return () => { subCount -= 1; }; },
                checkForUpdates: overrides.checkForUpdates || (async () => ({ ok: true })),
                getUpdateState: overrides.getUpdateState,
                downloadUpdate: overrides.downloadUpdate,
                installUpdate: overrides.installUpdate
            }
        },
        document: {
            readyState: 'complete',
            getElementById: id => els[id] || null,
            querySelector: () => null,
            addEventListener() {}
        },
        setInterval,
        clearInterval,
        console,
        setTimeout
    };
    context.globalThis = context;
    vm.createContext(context);
    const code = fs.readFileSync(path.join(__dirname, '../../src/js/about.js'), 'utf8');
    vm.runInContext(code + '\nthis.__aboutTest = { initAboutEvents, refreshAboutVersion, openAbout, handleUpdateStatus, checkForUpdates, startAboutDownload };', context);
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

    test('available shows explicit download button (not fake 正在下载), click starts download and progress updates bar', async () => {
        let downloadCalls = 0;
        const { api, els, push } = loadAboutJs({
            downloadUpdate: async () => { downloadCalls++; return { ok: true }; }
        });
        api.initAboutEvents();
        await new Promise(r => setTimeout(r, 10));
        push({ type: 'available', version: '2.6.22' });
        expect(els['about-download-btn'].style.display).toBe('inline-flex');
        expect(els['install-update-btn'].style.display).toBe('none');
        expect(els['update-status'].textContent).toContain('2.6.22');
        expect(els['update-status'].textContent).not.toContain('正在下载…');

        await els['about-download-btn']._click();
        expect(downloadCalls).toBe(1);
        push({ type: 'progress', percent: 45.2 });
        expect(els['about-update-progress-wrap'].style.display).toBe('block');
        expect(els['about-update-progress-bar'].style.width).toBe('45%');
        expect(els['update-status'].textContent).toContain('45%');
        expect(els['about-download-btn'].disabled).toBe(true);

        push({ type: 'downloaded', version: '2.6.22' });
        expect(els['install-update-btn'].style.display).toBe('inline-flex');
        expect(els['about-download-btn'].style.display).toBe('none');
    });

    test('opening About syncs in-flight download progress from getUpdateState cache', async () => {
        const { els } = loadAboutJs({
            getUpdateState: async () => ({ phase: 'progress', version: '2.6.22', percent: 62 })
        });
        await new Promise(r => setTimeout(r, 20));
        expect(els['update-status'].textContent).toContain('62%');
        expect(els['about-update-progress-bar'].style.width).toBe('62%');
        expect(els['about-download-btn'].style.display).toBe('inline-flex');
    });
});
