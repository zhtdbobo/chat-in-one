// Main-process catalog manager for built-in agency-agents personas.
// - Bundled baseline JSON ships inside the app (offline-ready).
// - One-click online update downloads the upstream zip via Electron net
//   (Chromium network stack -> follows system proxy) and caches under userData.
// - Enabled role ids live in store key 'agencyAgents' ({ enabledIds: [...] }).
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { buildCatalogFromFiles, filesFromZip, normalizeCatalog } = require('./catalogCore');

const UPSTREAM_ZIP_URL = 'https://codeload.github.com/msitarzewski/agency-agents/zip/refs/heads/main';
// Ordered sources: official GitHub download first, gh-proxy mirror fallback
// (same mirror domain already used by the app auto-updater).
const UPSTREAM_ZIP_URLS = [
    UPSTREAM_ZIP_URL,
    'https://gh-proxy.com/https://github.com/msitarzewski/agency-agents/archive/refs/heads/main.zip'
];
const STORE_KEY = 'agencyAgents';

// Small, practical starter set enabled on first run (filtered to existing ids).
const DEFAULT_ENABLED_IDS = [
    'engineering-frontend-developer',
    'engineering-backend-architect',
    'engineering-code-reviewer',
    'engineering-software-architect',
    'engineering-prompt-engineer'
];

function defaultDownloadZip(url, timeoutMs = 60000, maxBytes = 64 * 1024 * 1024) {
    const { net } = require('electron');
    return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (fn, value) => { if (settled) return; settled = true; clearTimeout(timer); fn(value); };
        let req;
        try {
            req = net.request({ url, method: 'GET' }); // default redirect mode follows upstream redirects
        } catch (error) {
            return reject(error);
        }
        const timer = setTimeout(() => {
            try { req.abort(); } catch (_) {}
            finish(reject, new Error('下载角色库超时，请检查网络后重试'));
        }, timeoutMs);
        req.setHeader('User-Agent', 'chat-in-one-agency-updater/1.0');
        req.on('error', error => finish(reject, new Error('网络请求失败：' + (error?.message || error))));
        req.on('response', res => {
            const status = res.statusCode || 0;
            if (status !== 200) {
                res.resume();
                try { req.abort(); } catch (_) {}
                return finish(reject, new Error('下载失败（HTTP ' + status + '）'));
            }
            const chunks = [];
            let size = 0;
            res.on('data', chunk => {
                if (settled) return;
                size += chunk.length;
                if (size > maxBytes) {
                    try { req.abort(); } catch (_) {}
                    return finish(reject, new Error('角色库压缩包超过大小上限'));
                }
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            });
            res.on('end', () => finish(resolve, Buffer.concat(chunks)));
            res.on('error', error => finish(reject, error));
        });
        req.end();
    });
}

function createAgencyAgentsManager({
    store,
    userDataDir,
    downloadZip = defaultDownloadZip,
    baselinePath = path.join(__dirname, '..', '..', '..', 'data', 'agency-agents-baseline.json'),
    zhMapPath = path.join(__dirname, '..', '..', '..', 'data', 'agency-agents-zh.json')
}) {
    const cachePath = path.join(userDataDir, 'agency-agents-catalog.json');
    let baseline = null;
    let active = null;
    let activeSource = 'builtin';
    let updatingPromise = null;

    function loadBaseline() {
        if (baseline) return baseline;
        const parsed = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
        baseline = normalizeCatalog(parsed);
        if (!baseline) throw new Error('内置角色库数据损坏');
        return baseline;
    }

    function loadZhMap() {
        try { return JSON.parse(fs.readFileSync(zhMapPath, 'utf8')); }
        catch (_) { return { divisions: {}, agents: {} }; }
    }

    function ensureLoaded() {
        if (active) return;
        const base = loadBaseline();
        let cached = null;
        try {
            if (fs.existsSync(cachePath)) {
                cached = normalizeCatalog(JSON.parse(fs.readFileSync(cachePath, 'utf8')));
            }
        } catch (_) { cached = null; }
        if (cached) { active = cached; activeSource = 'online-cache'; }
        else { active = base; activeSource = 'builtin'; }
    }

    function getEnabledSet() {
        ensureLoaded();
        const raw = store ? store.get(STORE_KEY) : null;
        const validIds = new Set(active.agents.map(a => a.id));
        let ids;
        if (raw && Array.isArray(raw.enabledIds)) {
            ids = raw.enabledIds.filter(id => typeof id === 'string' && validIds.has(id));
        } else {
            ids = DEFAULT_ENABLED_IDS.filter(id => validIds.has(id));
        }
        return new Set(ids);
    }

    function persistEnabledSet(set) {
        if (store) store.set(STORE_KEY, { enabledIds: Array.from(set) });
    }

    function metaInfo() {
        ensureLoaded();
        return {
            source: activeSource,
            syncedAt: active.syncedAt || '',
            ref: active.ref || 'main',
            upstream: active.upstream || 'https://github.com/msitarzewski/agency-agents',
            license: active.license || 'MIT',
            totalCount: active.agents.length
        };
    }

    function listSummary() {
        ensureLoaded();
        const enabledSet = getEnabledSet();
        const divisions = active.divisions.map(d => ({
            ...d,
            count: active.agents.filter(a => a.division === d.key).length
        }));
        const agents = active.agents.map(a => ({
            id: a.id,
            division: a.division,
            name: a.name,
            nameZh: a.nameZh || '',
            nameLabel: a.nameZh || a.name,
            descLabel: a.descZh || a.desc || '',
            emoji: a.emoji,
            color: a.color,
            enabled: enabledSet.has(a.id)
        }));
        return { ok: true, meta: metaInfo(), divisions, agents };
    }

    function getPrompts(ids) {
        ensureLoaded();
        const list = Array.isArray(ids) ? ids.slice(0, 500).filter(x => typeof x === 'string') : [];
        const wanted = new Set(list);
        const prompts = {};
        const names = {};
        for (const a of active.agents) {
            if (!wanted.has(a.id)) continue;
            prompts[a.id] = a.prompt;
            names[a.id] = a.nameZh || a.name;
        }
        return { ok: true, prompts, names };
    }

    function setEnabled(payload = {}) {
        ensureLoaded();
        const enabledSet = getEnabledSet();
        const validIds = new Set(active.agents.map(a => a.id));
        if (typeof payload.id === 'string') {
            if (!validIds.has(payload.id)) return { ok: false, error: '角色不存在：' + payload.id.slice(0, 80) };
            if (payload.enabled === true) enabledSet.add(payload.id);
            else enabledSet.delete(payload.id);
        } else if (payload.all === true || payload.none === true) {
            enabledSet.clear();
            if (payload.all === true) for (const id of validIds) enabledSet.add(id);
        }
        persistEnabledSet(enabledSet);
        return { ok: true, enabledCount: enabledSet.size, enabledIds: Array.from(enabledSet) };
    }

    function updateFromUpstream() {
        if (updatingPromise) return updatingPromise;
        updatingPromise = (async () => {
            ensureLoaded();
            let zip = null;
            let usedUrl = UPSTREAM_ZIP_URLS[0];
            const errors = [];
            for (const url of UPSTREAM_ZIP_URLS) {
                try {
                    zip = await downloadZip(url, 45000);
                    usedUrl = url;
                    break;
                } catch (error) {
                    errors.push(String(error?.message || error));
                }
            }
            if (!zip) throw new Error('官方源与加速源均下载失败：' + errors.join('；'));
            const { files, license } = filesFromZip(zip);
            const next = buildCatalogFromFiles(files, { zhMap: loadZhMap(), ref: 'main' });
            if (license) next.license = 'MIT';
            if (!normalizeCatalog(next)) throw new Error('下载到的角色库结构校验失败');
            const serialized = JSON.stringify(next);
            fs.mkdirSync(path.dirname(cachePath), { recursive: true });
            const tmp = cachePath + '.' + process.pid + '.' + Date.now() + '.tmp';
            fs.writeFileSync(tmp, serialized, 'utf8');
            try { fs.renameSync(tmp, cachePath); }
            catch (_) {
                try { fs.rmSync(cachePath, { force: true }); } catch (__) {}
                fs.renameSync(tmp, cachePath);
            }
            const enabledSet = getEnabledSet();
            active = next;
            activeSource = 'online-cache';
            // Prune removed roles from stored enabled ids, preserving user choice.
            const validIds = new Set(active.agents.map(a => a.id));
            const pruned = new Set([...enabledSet].filter(id => validIds.has(id)));
            persistEnabledSet(pruned);
            return {
                ok: true,
                count: active.agents.length,
                meta: metaInfo(),
                usedMirror: usedUrl !== UPSTREAM_ZIP_URLS[0],
                sourceUrl: usedUrl
            };
        })().finally(() => { updatingPromise = null; });
        return updatingPromise;
    }

    function resetToBuiltin() {
        ensureLoaded();
        try { if (fs.existsSync(cachePath)) fs.rmSync(cachePath, { force: true }); } catch (_) {}
        active = loadBaseline();
        activeSource = 'builtin';
        return { ok: true, count: active.agents.length, meta: metaInfo() };
    }

    return { listSummary, getPrompts, setEnabled, updateFromUpstream, resetToBuiltin, metaInfo };
}

let defaultManager = null;
function getDefaultManager() {
    if (!defaultManager) {
        const { app } = require('electron');
        const { getStore } = require('../store');
        defaultManager = createAgencyAgentsManager({
            store: getStore(),
            userDataDir: app.getPath('userData')
        });
    }
    return defaultManager;
}

module.exports = { createAgencyAgentsManager, getDefaultManager, UPSTREAM_ZIP_URL, UPSTREAM_ZIP_URLS };
