jest.mock('electron', () => ({
    app: { quit: jest.fn() },
    BrowserWindow: { getAllWindows: jest.fn().mockReturnValue([]) }
}));

const {
    runInstallUpdate,
    runUpdateCheckWithFallback,
    setUpdateFeed,
    UPDATE_FEEDS
} = require('../../src/js/main/updater');

describe('Updater install safety', () => {
    test('uses only electron-updater for installation', () => {
        const quitAndInstall = jest.fn();

        const result = runInstallUpdate({ quitAndInstall });

        expect(result).toBe('auto-updater');
        expect(quitAndInstall).toHaveBeenCalledWith(false, true);
    });

    test('does not quit or execute a fallback installer when updater is unavailable', () => {
        expect(runInstallUpdate({ quitAndInstall: null })).toBe('unavailable');
    });

    test('configures the gh-proxy.com generic feed for verified release downloads', () => {
        const updater = { setFeedURL: jest.fn() };

        setUpdateFeed(updater, 'proxy');

        expect(updater.setFeedURL).toHaveBeenCalledWith({
            provider: 'generic',
            url: 'https://gh-proxy.com/https://github.com/zhtdbobo/LightPilot/releases/latest/download'
        });
        expect(UPDATE_FEEDS.github).toEqual({
            provider: 'generic',
            url: 'https://github.com/zhtdbobo/LightPilot/releases/latest/download'
        });
    });

    test('falls back to the official GitHub feed when the proxy fails', async () => {
        const updater = {
            setFeedURL: jest.fn(),
            checkForUpdates: jest.fn()
                .mockRejectedValueOnce(new Error('proxy unavailable'))
                .mockResolvedValueOnce({ downloadPromise: Promise.resolve() })
        };
        jest.spyOn(console, 'warn').mockImplementation(() => {});

        const result = await runUpdateCheckWithFallback(updater);

        expect(result).toEqual(expect.objectContaining({ ok: true, source: 'github' }));
        expect(updater.setFeedURL).toHaveBeenNthCalledWith(1, UPDATE_FEEDS.proxy);
        expect(updater.setFeedURL).toHaveBeenNthCalledWith(2, UPDATE_FEEDS.github);
        console.warn.mockRestore();
    });

    test('preflight: already on newer/equal version returns not-available without calling electron-updater', async () => {
        const updater = { setFeedURL: jest.fn(), checkForUpdates: jest.fn() };
        const statuses = [];
        const preflightFetch = jest.fn().mockResolvedValue({
            ok: true,
            text: async () => 'version: 2.6.0\nfiles: []\n'
        });
        const result = await runUpdateCheckWithFallback(updater, {
            preflightFetch,
            currentVersion: '2.6.3',
            sendStatus: s => statuses.push(s)
        });
        expect(result).toMatchObject({ ok: true, source: 'proxy', version: '2.6.0', upToDate: true });
        expect(updater.checkForUpdates).not.toHaveBeenCalled();
        expect(statuses).toEqual([expect.objectContaining({ type: 'checking' }), { type: 'not-available' }]);
    });

    test('preflight: times out stalled proxy via AbortSignal and falls back to GitHub generic feed', async () => {
        const updater = {
            setFeedURL: jest.fn(),
            checkForUpdates: jest.fn().mockResolvedValue({ downloadPromise: new Promise(() => {}) })
        };
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const calls = [];
        const preflightFetch = jest.fn().mockImplementation((url, init) => new Promise((resolve, reject) => {
            calls.push(url);
            if (url.includes('gh-proxy.com')) {
                init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
                return; // stalled until abort
            }
            resolve({ ok: true, text: async () => 'version: 9.9.9\n' });
        }));
        const statuses = [];
        const t0 = Date.now();
        const result = await runUpdateCheckWithFallback(updater, {
            preflightFetch,
            currentVersion: '2.6.3',
            preflightTimeoutMs: 50,
            sendStatus: s => statuses.push(s)
        });
        expect(Date.now() - t0).toBeLessThan(2000);
        expect(result).toMatchObject({ ok: true, source: 'github', version: '9.9.9' });
        expect(calls[0]).toContain('gh-proxy.com/');
        expect(calls[1]).toContain('https://github.com/zhtdbobo/LightPilot/releases/latest/download/latest.yml');
        expect(updater.setFeedURL).toHaveBeenCalledWith(UPDATE_FEEDS.github);
        // Returned even though downloadPromise never resolves.
        expect(statuses).toContainEqual({ type: 'available', version: '9.9.9' });
        console.warn.mockRestore();
    });

    test('preflight: returns failure after all sources fail and clears stuck checkForUpdatesPromise on timeout', async () => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const preflightFetch = jest.fn().mockRejectedValue(new Error('HTTP 502'));
        const updater = { setFeedURL: jest.fn(), checkForUpdates: jest.fn() };
        const result = await runUpdateCheckWithFallback(updater, {
            preflightFetch, currentVersion: '2.6.3', sendStatus: () => {}
        });
        expect(result.ok).toBe(false);
        expect(updater.checkForUpdates).not.toHaveBeenCalled();

        // Legacy metadata path with hung updater.checkForUpdates() must clear singleton promise.
        const hung = {
            setFeedURL: jest.fn(),
            checkForUpdates: jest.fn().mockImplementation(function () {
                const p = new Promise(() => {});
                hung.checkForUpdatesPromise = p;
                return p;
            })
        };
        const res2 = await runUpdateCheckWithFallback(hung, { sources: ['proxy'], timeoutMs: 40 });
        expect(res2.ok).toBe(false);
        expect(hung.checkForUpdatesPromise).toBeNull();
        console.warn.mockRestore();
    });

    test('fallback success resets suppressUpdaterEvents so download progress events are never silenced', async () => {
        const uMod = require('../../src/js/main/updater');
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const updater = {
            setFeedURL: jest.fn(),
            checkForUpdates: jest.fn()
                .mockRejectedValueOnce(new Error('proxy timed out')) // runMetadataCheck catch sets suppressUpdaterEvents=true
                .mockResolvedValueOnce({ downloadPromise: Promise.resolve() })
        };
        const res = await runUpdateCheckWithFallback(updater, { sources: ['proxy', 'github'], timeoutMs: 1000 });
        expect(res).toMatchObject({ ok: true, source: 'github' });
        expect(uMod.__test.isEventsSuppressed()).toBe(false);
        console.warn.mockRestore();
    });

    test('downloadUpdate un-suppresses events, emits initial progress and resets downloadStarted on failure for retry', async () => {
        const uMod = require('../../src/js/main/updater');
        const fake = { downloadUpdate: jest.fn().mockRejectedValueOnce(new Error('network reset')).mockResolvedValueOnce(undefined) };
        uMod.__test.setAutoUpdater(fake);
        uMod.sendUpdateStatus({ type: 'available', version: '2.6.21' });
        const r1 = uMod.downloadUpdate();
        expect(r1.ok).toBe(true);
        expect(uMod.getUpdateState().phase).toBe('progress');
        expect(uMod.__test.getDownloadStarted()).toBe(true);
        await new Promise(r => setTimeout(r, 30));
        expect(uMod.__test.getDownloadStarted()).toBe(false); // reset after failure
        const r2 = uMod.downloadUpdate();
        expect(r2.ok).toBe(true);
        expect(r2.alreadyDownloading).toBeUndefined();
        await new Promise(r => setTimeout(r, 20));
        expect(fake.downloadUpdate).toHaveBeenCalledTimes(2);
        uMod.__test.setAutoUpdater(null);
    });
});
