'use strict';

// Inbound WeChat non-text media -> workspace files + chat attachments + model input.
// - Images: saved to <workspace>/wechat-inbox/ and (for vision models) passed as
//   OpenAI `image_url` content parts.
// - UTF-8 text files: saved in full and also inlined (bounded) into the prompt so
//   text-only models can read them directly.
// - Binary files / videos / untranscribed voice: saved into the workspace inbox and
//   referenced by workspace-relative path for Agent tools to process.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_ATTACHMENTS_PER_MSG = 9;
const MAX_INLINE_TEXT_CHARS = 24000;
const MAX_MODEL_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_STORED_IMAGE_BYTES = 8 * 1024 * 1024;
const VISION_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

const TEXT_FILE_EXTS = new Set([
    'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'xml', 'yaml', 'yml',
    'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'java', 'c', 'h', 'cpp', 'hpp',
    'cs', 'go', 'rs', 'rb', 'php', 'swift', 'kt', 'css', 'html', 'htm', 'sql',
    'sh', 'bat', 'cmd', 'ps1', 'log', 'ini', 'cfg', 'conf', 'toml'
]);

const MIME_EXT_MAP = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
    'video/mp4': 'mp4', 'application/pdf': 'pdf', 'text/plain': 'txt', 'text/markdown': 'md'
};

function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
}

function guessMime(name, fallback = '') {
    const ext = String(name || '').split('.').pop().toLowerCase();
    const map = {
        jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
        pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', json: 'application/json',
        csv: 'text/csv', mp4: 'video/mp4', zip: 'application/zip', mp3: 'audio/mpeg', wav: 'audio/wav'
    };
    return map[ext] || fallback || 'application/octet-stream';
}

function isTextLikeFile(name, mimeType, buffer) {
    if (!buffer || !buffer.length) return true;
    if (buffer.subarray(0, Math.min(8192, buffer.length)).includes(0)) return false;
    const mime = String(mimeType || '').toLowerCase();
    if (mime.startsWith('text/') || /^(application\/(json|xml|javascript|x-yaml|sql))/.test(mime)) return true;
    const cleanName = String(name || '').toLowerCase();
    if (cleanName.endsWith('.env.example')) return true;
    const ext = cleanName.includes('.') ? cleanName.split('.').pop() : '';
    if (TEXT_FILE_EXTS.has(ext)) return true;
    if (!ext) {
        try {
            const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, 8192));
            // eslint-disable-next-line no-control-regex
            return !/[\u0001-\u0008\u000b\u000e-\u001f]/.test(text);
        } catch (_) { return false; }
    }
    return false;
}

function sanitizeExtension(fileName, mimeType, kind) {
    const ext = path.extname(String(fileName || '')).replace(/^\./, '').toLowerCase();
    if (/^[a-z0-9]{1,8}$/.test(ext)) return '.' + ext;
    if (kind === 'image') return '.' + (MIME_EXT_MAP[mimeType] || 'jpg');
    if (kind === 'video') return '.mp4';
    if (kind === 'voice') return '.silk';
    return MIME_EXT_MAP[mimeType] ? '.' + MIME_EXT_MAP[mimeType] : '.bin';
}

function emptyMediaResult() {
    return { imageParts: [], chatAttachments: [], promptExtraBlocks: [], notices: [], errors: [], savedRelPaths: [] };
}

async function processWechatMediaItems(refs, options = {}) {
    const out = emptyMediaResult();
    const list = Array.isArray(refs) ? refs : [];
    if (!list.length) return out;
    const workspaceRoot = options.workspaceRoot;
    const downloadMedia = options.downloadMedia;
    if (!workspaceRoot || typeof downloadMedia !== 'function') {
        out.errors.push('媒体处理环境未就绪');
        return out;
    }
    const inboxDir = path.join(workspaceRoot, 'wechat-inbox');
    const selected = list.slice(0, MAX_ATTACHMENTS_PER_MSG);
    if (list.length > MAX_ATTACHMENTS_PER_MSG) {
        out.notices.push(`一条消息最多处理 ${MAX_ATTACHMENTS_PER_MSG} 个附件，已忽略超出的 ${list.length - MAX_ATTACHMENTS_PER_MSG} 个。`);
    }

    for (const ref of selected) {
        const label = { image: '图片', file: '文件', video: '视频', voice: '语音' }[ref.kind] || '附件';
        try {
            const dl = await downloadMedia(ref);
            if (dl && dl.skipped) continue; // voice transcript already extracted
            const buffer = Buffer.isBuffer(dl.buffer) ? dl.buffer : Buffer.from(dl.buffer || '');
            const mimeType = String(dl.mimeType || ref.mimeType || guessMime(ref.fileName));
            const baseClean = path.basename(String(ref.fileName || label).replace(/\\/g, '/'))
                .replace(/[\u0000-\u001f\u007f]/g, '').replace(/[^\w\u4e00-\u9fff.\- ()（）]/g, '_').slice(0, 80) || label;
            const stem = baseClean.includes('.') ? baseClean.slice(0, baseClean.lastIndexOf('.')) : baseClean;
            const ext = sanitizeExtension(baseClean, mimeType, ref.kind);
            const uniqueName = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${stem.slice(0, 50)}${ext}`;
            fs.mkdirSync(inboxDir, { recursive: true });
            const absPath = path.join(inboxDir, uniqueName);
            fs.writeFileSync(absPath, buffer);
            const relPath = 'wechat-inbox/' + uniqueName;
            out.savedRelPaths.push(relPath);

            if (ref.kind === 'image') {
                const canInline = VISION_IMAGE_MIMES.has(mimeType) && buffer.length <= MAX_MODEL_IMAGE_BYTES;
                const dataUri = canInline || buffer.length <= MAX_STORED_IMAGE_BYTES
                    ? `data:${mimeType};base64,${buffer.toString('base64')}` : '';
                if (canInline) out.imageParts.push({ type: 'image_url', image_url: { url: dataUri, detail: 'auto' } });
                out.chatAttachments.push({
                    name: baseClean, type: mimeType, size: buffer.length,
                    ...(dataUri ? { data: dataUri } : {}), localPath: relPath
                });
                out.promptExtraBlocks.push(`[图片附件: ${baseClean}（${formatBytes(buffer.length)}），已保存到工作区 ${relPath}]`);
                if (!canInline) out.notices.push(`图片「${baseClean}」格式或体积不适合直接送入模型，已保存到 ${relPath}。`);
            } else if (ref.kind === 'file') {
                out.chatAttachments.push({ name: baseClean, type: mimeType, size: buffer.length, localPath: relPath });
                if (isTextLikeFile(baseClean, mimeType, buffer)) {
                    let text = new TextDecoder('utf-8', { fatal: false }).decode(buffer).replace(/^\uFEFF/, '');
                    const truncated = text.length > MAX_INLINE_TEXT_CHARS;
                    if (truncated) text = text.slice(0, MAX_INLINE_TEXT_CHARS);
                    out.promptExtraBlocks.push(`[文本文件附件: ${baseClean}（完整文件已保存到 ${relPath}）]\n${text}${truncated ? '\n…[内联预览已截断，完整内容请读取工作区文件]' : ''}`);
                } else {
                    out.promptExtraBlocks.push(`[文件附件: ${baseClean}（${formatBytes(buffer.length)}）已保存到工作区 ${relPath}，可用工具读取/处理]`);
                }
            } else if (ref.kind === 'video') {
                out.chatAttachments.push({ name: baseClean, type: mimeType || 'video/mp4', size: buffer.length, localPath: relPath });
                out.promptExtraBlocks.push(`[视频附件: ${baseClean}（${formatBytes(buffer.length)}）已保存到工作区 ${relPath}，可用工作区工具查看/处理；当前不能直接作为视频画面输入模型]`);
                out.notices.push(`视频已保存到工作区 ${relPath}（以路径方式交给 Agent 处理）。`);
            } else if (ref.kind === 'voice') {
                out.chatAttachments.push({ name: baseClean, type: mimeType, size: buffer.length, localPath: relPath });
                out.promptExtraBlocks.push(`[语音附件: 这条语音没有微信文字转写，原始语音已保存到工作区 ${relPath}]`);
                out.notices.push('收到一条没有文字转写的语音，原文件已保存到工作区；复杂需求也可以直接打字发给我。');
            }
        } catch (e) {
            const reason = String(e && e.message || e || '未知错误').slice(0, 120);
            out.errors.push(`${label}「${String(ref.fileName || '').slice(0, 30)}」处理失败：${reason}`);
        }
    }
    return out;
}

// Convert stored chat messages (1:1 index-preserving for agentRunRefs) into messages
// suitable for the Agent loop. The current user turn may carry OpenAI image parts and
// enriched text (inlined text files + workspace paths).
function buildModelMessagesFromChat(messages, options = {}) {
    const list = Array.isArray(messages) ? messages : [];
    const currentIndex = Number.isInteger(options.currentIndex) ? options.currentIndex : -1;
    const vision = options.vision === true;
    let historyImageBudget = 8; // bound resending old base64 images across turns
    return list.map((m, index) => {
        if (!m || typeof m !== 'object') return m;
        if (index === currentIndex && options.currentModelContent !== undefined) {
            return { role: m.role, content: options.currentModelContent };
        }
        if (m.role === 'user' && m.content && typeof m.content === 'object' && !Array.isArray(m.content) && Array.isArray(m.content.attachments)) {
            const text = String(m.content.content || '');
            const parts = [];
            if (text) parts.push({ type: 'text', text });
            for (const att of m.content.attachments) {
                const data = String(att && att.data || '');
                if (vision && historyImageBudget > 0 && /^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(data)) {
                    historyImageBudget--;
                    parts.push({ type: 'image_url', image_url: { url: data, detail: 'auto' } });
                } else if (att && att.localPath && !(att && String(att.type || '').startsWith('image/'))) {
                    parts.push({ type: 'text', text: `[历史附件: ${att.name || '文件'}，路径 ${att.localPath}]` });
                }
            }
            const allText = parts.every(p => p.type === 'text');
            return { role: 'user', content: parts.length ? (allText ? parts.map(p => p.text).join('\n\n') : parts) : text };
        }
        return { role: m.role, content: m.content };
    });
}

module.exports = {
    MAX_ATTACHMENTS_PER_MSG, MAX_INLINE_TEXT_CHARS, MAX_MODEL_IMAGE_BYTES,
    formatBytes, guessMime, isTextLikeFile, processWechatMediaItems, buildModelMessagesFromChat
};
