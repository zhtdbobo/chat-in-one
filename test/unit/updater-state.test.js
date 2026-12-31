// Updater cached state, release notes fetch, main-window-only broadcast & startup check.
const sentMessages = [];
let mockWindows = [];

jest.mock('electron', () => ({
    app: { getVersion: jest.fn(() => '2.6.15'), isPackaged: false, quit: jest.fn() },
    BrowserWindow: { getAllWindows: jest.fn(() => mockWindows) }
}));

describe('updater state cache & broadcasts', () => {
    let originalFetch;
    beforeEach(() => {
        sentMessages.length = 0;
        originalFetch = global.fetch;
        mockWindows = [
            { isDestroyed: () => false, webContents: { __permissionConfirmDialog: true, send: (ch, p) => sentMessages.push({ to: 'modal', ch, p }) } },
            { isDestroyed: () => false, webContents: { send: (ch, p) => sentMessages.push({ to: 'main', ch, p }) } }
        ];
    });
    afterEach(() => { global.fetch = originalFetch; });

    test('normalizeReleaseNotes converts HTML/array notes to clean text and strips tags', () => {
        const { normalizeReleaseNotes } = require('../../src/js/main/updater');
        expect(normalizeReleaseNotes('<ul><li>功能A &amp; 改进</li><li>修复B</li></ul>')).toContain('- 功能A & 改进');
        expect(normalizeReleaseNotes([{ version: '2.6.16', note: '第一条' }, { note: '第二条' }])).toBe('第一条\n\n第二条');
    });

    test('sendUpdateStatus updates getUpdateState cache, broadcasts ONLY to main windows and fetches release notes', async () => {
        global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ body: '## 9.9.9 更新\n- 新增功能甲\n- 修复乙' }) });
        const u = require('../../src/js/main/updater');
        u.sendUpdateStatus({ type: 'available', version: '9.9.9' });
        expect(u.getUpdateState().phase).toBe('available');
        expect(u.getUpdateState().version).toBe('9.9.9');
        expect(sentMessages.every(m => m.to === 'main')).toBe(true);
        expect(sentMessages.some(m => m.to === 'modal')).toBe(false);

        // wait for background release notes fetch to finish
        for (let i = 0; i < 20 && !u.getUpdateState().releaseNotes; i++) {
            await new Promise(r => setTimeout(r, 20));
        }
        expect(u.getUpdateState().releaseNotes).toContain('新增功能甲');

        u.sendUpdateStatus({ type: 'progress', percent: 42.4 });
        expect(u.getUpdateState().percent).toBeCloseTo(42.4);
        u.sendUpdateStatus({ type: 'downloaded', version: '9.9.9' });
        expect(u.getUpdateState().phase).toBe('downloaded');
        expect(u.getUpdateState().percent).toBe(100);
    });

    test('fetchReleaseNotes tries proxy first then GitHub official and caches result', async () => {
        const { fetchReleaseNotes } = require('../../src/js/main/updater');
        const urls = [];
        const fakeFetch = jest.fn(async url => {
            urls.push(url);
            if (String(url).startsWith('https://gh-proxy.com')) return { ok: false, status: 404 };
            return { ok: true, json: async () => ({ body: 'Official body' }) };
        });
        const body = await fetchReleaseNotes('8.8.8', fakeFetch, 1000);
        expect(body).toBe('Official body');
        expect(urls[0]).toContain('gh-proxy.com');
        expect(urls[1]).toContain('api.github.com/repos/zhtdbobo/LightPilot/releases/tags/v8.8.8');
        // cached: second call does not invoke fetch again
        const again = await fetchReleaseNotes('8.8.8', fakeFetch, 1000);
        expect(again).toBe('Official body');
        expect(fakeFetch).toHaveBeenCalledTimes(2);
    });

    test('fetchReleaseNotes sends User-Agent and never caches empty body (retries later)', async () => {
        const { fetchReleaseNotes } = require('../../src/js/main/updater');
        let bodies = ['', ''];
        const fakeFetch = jest.fn(async (url, init) => {
            expect(init.headers['User-Agent']).toBe('LightPilot-Updater');
            const b = bodies.shift() || '';
            return { ok: true, json: async () => ({ body: b }) };
        });
        const first = await fetchReleaseNotes('8.8.10', fakeFetch, 1000);
        expect(first).toBe(''); // proxy '' -> official '' (2 calls), NOT cached
        expect(fakeFetch).toHaveBeenCalledTimes(2);
        bodies.push('Later body');
        const second = await fetchReleaseNotes('8.8.10', fakeFetch, 1000);
        expect(second).toBe('Later body'); // re-fetched because '' was not cached
        expect(fakeFetch).toHaveBeenCalledTimes(3);
    });

    test('downloadUpdate never starts on available status; explicit call starts once (dedupes)', () => {
        const u = require('../../src/js/main/updater');
        const fakeAuto = { downloadUpdate: jest.fn(() => new Promise(() => {})) };
        u.__test.setAutoUpdater(fakeAuto);
        u.sendUpdateStatus({ type: 'not-available' });
        u.sendUpdateStatus({ type: 'available', version: '7.7.7' });
        expect(fakeAuto.downloadUpdate).not.toHaveBeenCalled();
        expect(u.downloadUpdate()).toEqual({ ok: true });
        expect(u.downloadUpdate()).toMatchObject({ ok: true, alreadyDownloading: true });
        expect(fakeAuto.downloadUpdate).toHaveBeenCalledTimes(1);
        u.__test.setAutoUpdater(null);
    });
});
