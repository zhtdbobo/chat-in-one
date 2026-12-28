// Pure catalog parser / builder for bundled and online-updated agency-agents.
// No Electron dependencies so unit tests and scripts can reuse the exact logic.
'use strict';

const zlib = require('node:zlib');

const MAX_ZIP_ENTRIES = 4000;
const MAX_ENTRY_BYTES = 2 * 1024 * 1024; // 2 MiB per markdown file is plenty
const MAX_TOTAL_UNCOMPRESSED = 64 * 1024 * 1024; // 64 MiB total budget
const MAX_PROMPT_CHARS = 120000;

const SAFE_COLOR = /^#[0-9a-fA-F]{6}$/;

function cleanScalar(value) {
    let v = String(value == null ? '' : value).trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
        v = v.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    } else if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) {
        v = v.slice(1, -1).replace(/''/g, "'");
    }
    return v.trim();
}

function parseAgentMarkdown(raw) {
    const text = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
    const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
    if (!match) return null;
    const front = match[1];
    const body = match[2].trim();
    const fields = {};
    for (const line of front.split('\n')) {
        const m = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line);
        if (!m) continue;
        fields[m[1]] = cleanScalar(m[2]);
    }
    if (!fields.name || !body) return null;
    return {
        name: fields.name.slice(0, 120),
        description: String(fields.description || '').slice(0, 600),
        color: SAFE_COLOR.test(fields.color || '') ? fields.color : '',
        emoji: String(fields.emoji || '').trim().slice(0, 8),
        vibe: String(fields.vibe || '').slice(0, 240),
        prompt: body.slice(0, MAX_PROMPT_CHARS)
    };
}

// Minimal ZIP reader using central directory (stored or deflate entries).
// Rejects zip-slip paths, zip bombs above budgets, and corrupt archives.
function unzipEntries(zipBuffer, { acceptPath } = {}) {
    const buf = Buffer.isBuffer(zipBuffer) ? zipBuffer : Buffer.from(zipBuffer || []);
    if (buf.length < 22) throw new Error('ZIP 文件不完整');
    const minSearch = Math.max(0, buf.length - 65557);
    let eocd = -1;
    for (let i = buf.length - 22; i >= minSearch; i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('找不到 ZIP 目录结尾标记');
    const count = buf.readUInt16LE(eocd + 10);
    let offset = buf.readUInt32LE(eocd + 16);
    if (count > MAX_ZIP_ENTRIES || offset >= buf.length) throw new Error('ZIP 目录超出安全范围');
    const out = new Map();
    let totalBytes = 0;
    for (let n = 0; n < count; n++) {
        if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== 0x02014b50) {
            throw new Error('ZIP 中央目录损坏');
        }
        const method = buf.readUInt16LE(offset + 10);
        const compSize = buf.readUInt32LE(offset + 20);
        const uncompSize = buf.readUInt32LE(offset + 24);
        const nameLen = buf.readUInt16LE(offset + 28);
        const extraLen = buf.readUInt16LE(offset + 30);
        const commentLen = buf.readUInt16LE(offset + 32);
        const localOffset = buf.readUInt32LE(offset + 42);
        const name = buf.toString('utf8', offset + 46, offset + 46 + nameLen);
        offset += 46 + nameLen + extraLen + commentLen;

        if (!name || name.endsWith('/') || name.includes('\\') || name.startsWith('/')) continue;
        const parts = name.split('/');
        if (parts.some(p => p === '..' || p === '' || p.includes('\0'))) continue;
        if (parts[0] === '__MACOSX') continue;
        if (acceptPath && !acceptPath(name)) continue;

        if (uncompSize > MAX_ENTRY_BYTES) continue;
        if (totalBytes + uncompSize > MAX_TOTAL_UNCOMPRESSED) throw new Error('ZIP 解压体积超过上限');
        if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
            throw new Error('ZIP 本地文件头损坏');
        }
        const localNameLen = buf.readUInt16LE(localOffset + 26);
        const localExtraLen = buf.readUInt16LE(localOffset + 28);
        const dataStart = localOffset + 30 + localNameLen + localExtraLen;
        if (dataStart + compSize > buf.length) throw new Error('ZIP 数据块越界');
        const raw = buf.subarray(dataStart, dataStart + compSize);
        let data;
        try {
            if (method === 0) data = raw;
            else if (method === 8) data = zlib.inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES });
            else continue;
        } catch (_) {
            throw new Error('ZIP 条目解压失败');
        }
        totalBytes += data.length;
        out.set(name, data);
    }
    return out;
}

// files: Array<{ path, content }> where path is relative to repo root (using '/').
function buildCatalogFromFiles(files, { zhMap = {}, ref = 'main', syncedAt } = {}) {
    if (!Array.isArray(files) || !files.length) throw new Error('未找到任何上游文件');
    const divRaw = files.find(f => f.path === 'divisions.json');
    if (!divRaw) throw new Error('上游压缩包缺少 divisions.json');
    let divisionsJson;
    try { divisionsJson = JSON.parse(divRaw.content); } catch (_) { throw new Error('divisions.json 解析失败'); }
    const divDefs = divisionsJson && divisionsJson.divisions;
    if (!divDefs || typeof divDefs !== 'object' || Array.isArray(divDefs)) {
        throw new Error('divisions.json 格式不正确');
    }

    const zhDivisions = (zhMap && zhMap.divisions) || {};
    const zhAgents = (zhMap && zhMap.agents) || {};
    const divisions = [];
    const agents = [];
    const seenIds = new Set();

    for (const key of Object.keys(divDefs)) {
        const d = divDefs[key] || {};
        divisions.push({
            key,
            label: String(d.label || key),
            labelZh: String(zhDivisions[key] || d.label || key),
            color: SAFE_COLOR.test(d.color || '') ? d.color : '#6366f1',
            icon: String(d.icon || 'Sparkles')
        });
        const prefix = key + '/';
        const candidates = files.filter(f => {
            if (!f.path.startsWith(prefix) || !f.path.endsWith('.md')) return false;
            const rel = f.path.slice(prefix.length);
            if (!rel || rel.includes('/')) return false; // division root .md files only
            if (/^(README|LICENSE|CHANGELOG|CONTRIBUTING)/i.test(rel.slice(0, -3))) return false;
            return true;
        });
        candidates.sort((a, b) => a.path.localeCompare(b.path));
        for (const file of candidates) {
            const parsed = parseAgentMarkdown(file.content);
            if (!parsed) continue;
            const base = file.path.slice(prefix.length, -3);
            const id = base; // upstream filename basename is the canonical id
            if (seenIds.has(id)) continue;
            seenIds.add(id);
            const zh = zhAgents[id] || {};
            agents.push({
                id,
                division: key,
                name: parsed.name,
                nameZh: String(zh.nameZh || '').trim() || '',
                desc: parsed.description,
                descZh: String(zh.descZh || '').trim() || '',
                emoji: parsed.emoji || '🤖',
                color: parsed.color || d.color || '#6366f1',
                vibe: parsed.vibe || '',
                prompt: parsed.prompt
            });
        }
    }
    if (!agents.length) throw new Error('未解析出任何有效角色');
    return {
        schemaVersion: 1,
        source: 'agency-agents',
        upstream: 'https://github.com/msitarzewski/agency-agents',
        license: 'MIT',
        ref,
        syncedAt: syncedAt || new Date().toISOString(),
        divisions,
        agents
    };
}

function normalizeCatalog(raw) {
    if (!raw || typeof raw !== 'object' || raw.schemaVersion !== 1) return null;
    if (!Array.isArray(raw.agents) || !raw.agents.length || raw.agents.length > 2000) return null;
    if (!Array.isArray(raw.divisions) || !raw.divisions.length) return null;
    for (const a of raw.agents) {
        if (!a || typeof a.id !== 'string' || typeof a.prompt !== 'string' || !a.prompt.trim()) return null;
    }
    return raw;
}

function filesFromZip(zipBuffer) {
    const entries = unzipEntries(zipBuffer, {
        acceptPath: p => p.endsWith('/divisions.json') || p.endsWith('/LICENSE') || (p.endsWith('.md') && !p.includes('__MACOSX'))
    });
    const files = [];
    let license = '';
    for (const [entryPath, buf] of entries) {
        const rel = entryPath.split('/').slice(1).join('/'); // strip repo-branch top folder
        if (!rel) continue;
        if (rel === 'LICENSE') license = buf.toString('utf8');
        if (rel === 'divisions.json') files.push({ path: rel, content: buf.toString('utf8') });
        else if (rel.endsWith('.md') && rel.indexOf('/') > 0) {
            const top = rel.split('/')[0];
            if (top !== 'docs' && top !== '.github' && top !== 'scripts') {
                files.push({ path: rel, content: buf.toString('utf8') });
            }
        }
    }
    return { files, license };
}

module.exports = {
    parseAgentMarkdown,
    unzipEntries,
    filesFromZip,
    buildCatalogFromFiles,
    normalizeCatalog
};
