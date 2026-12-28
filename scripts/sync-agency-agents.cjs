#!/usr/bin/env node
// Sync upstream msitarzewski/agency-agents into bundled baseline data.
// Usage:
//   node scripts/sync-agency-agents.cjs --source <extracted-repo-dir>
//   node scripts/sync-agency-agents.cjs --zip <agency-agents.zip>
//   node scripts/sync-agency-agents.cjs            (downloads main zip over HTTPS)
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { filesFromZip, buildCatalogFromFiles } = require('../src/js/main/agency/catalogCore');

const ROOT = path.join(__dirname, '..');
const ZH_MAP_PATH = path.join(ROOT, 'src', 'data', 'agency-agents-zh.json');
const OUT_JSON = path.join(ROOT, 'src', 'data', 'agency-agents-baseline.json');
const OUT_LICENSE = path.join(ROOT, 'src', 'data', 'agency-agents-LICENSE.txt');
const UPSTREAM_ZIP = 'https://codeload.github.com/msitarzewski/agency-agents/zip/refs/heads/main';

function argValue(flag) {
    const i = process.argv.indexOf(flag);
    return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : '';
}

function downloadZip(url, redirects = 0) {
    return new Promise((resolve, reject) => {
        if (redirects > 5) return reject(new Error('重定向次数过多'));
        const req = https.get(url, { headers: { 'User-Agent': 'chat-in-one-agency-sync/1.0' } }, res => {
            const status = res.statusCode || 0;
            if (status >= 301 && status <= 308 && res.headers.location) {
                res.resume();
                return downloadZip(new URL(res.headers.location, url).toString(), redirects + 1).then(resolve, reject);
            }
            if (status !== 200) {
                res.resume();
                return reject(new Error('下载失败 HTTP ' + status));
            }
            const chunks = [];
            let size = 0;
            res.on('data', chunk => {
                size += chunk.length;
                if (size > 64 * 1024 * 1024) { req.destroy(new Error('下载体积超过上限')); return; }
                chunks.push(chunk);
            });
            res.on('end', () => resolve(Buffer.concat(chunks)));
        });
        req.setTimeout(60000, () => req.destroy(new Error('下载超时')));
        req.on('error', reject);
    });
}

function readLocalDirFiles(dir) {
    const files = [];
    const divPath = path.join(dir, 'divisions.json');
    files.push({ path: 'divisions.json', content: fs.readFileSync(divPath, 'utf8') });
    const divMeta = JSON.parse(files[0].content).divisions || {};
    for (const key of Object.keys(divMeta)) {
        const sub = path.join(dir, key);
        if (!fs.existsSync(sub)) continue;
        for (const name of fs.readdirSync(sub)) {
            if (!name.endsWith('.md')) continue;
            const full = path.join(sub, name);
            if (fs.statSync(full).isFile()) {
                files.push({ path: key + '/' + name, content: fs.readFileSync(full, 'utf8') });
            }
        }
    }
    const licPath = path.join(dir, 'LICENSE');
    const license = fs.existsSync(licPath) ? fs.readFileSync(licPath, 'utf8') : '';
    return { files, license };
}

async function main() {
    const sourceDir = argValue('--source');
    const zipPath = argValue('--zip');
    let files = [];
    let license = '';
    if (sourceDir) {
        ({ files, license } = readLocalDirFiles(path.resolve(sourceDir)));
    } else if (zipPath) {
        ({ files, license } = filesFromZip(fs.readFileSync(path.resolve(zipPath))));
    } else {
        const zip = await downloadZip(UPSTREAM_ZIP);
        ({ files, license } = filesFromZip(zip));
    }
    const zhMap = fs.existsSync(ZH_MAP_PATH)
        ? JSON.parse(fs.readFileSync(ZH_MAP_PATH, 'utf8')) : { divisions: {}, agents: {} };
    const catalog = buildCatalogFromFiles(files, { zhMap, ref: 'main' });
    fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
    fs.writeFileSync(OUT_JSON, JSON.stringify(catalog), 'utf8');
    if (license) fs.writeFileSync(OUT_LICENSE, license, 'utf8');
    const translated = catalog.agents.filter(a => a.nameZh).length;
    console.log('Wrote ' + path.relative(ROOT, OUT_JSON) + ': ' + catalog.agents.length +
        ' agents across ' + catalog.divisions.length + ' divisions (translated names: ' + translated + ')');
}

main().catch(err => { console.error('sync-agency-agents failed:', err?.message || err); process.exit(1); });
