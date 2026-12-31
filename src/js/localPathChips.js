// Local file/folder/image path chips for the composer.
// Supports: drag-drop of files/folders/images, paste from clipboard, and pasting
// or typing local absolute paths -> auto icon per type (folder/image/pdf/code/
// archive/text/file). Pure icon mapper is also exported for Jest unit tests.
(function (root) {
    'use strict';

    const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.ico']);
    const CODE_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.java', '.c', '.cpp', '.h', '.hpp', '.cs', '.go', '.rs', '.php', '.rb', '.swift', '.kt', '.css', '.scss', '.html', '.vue', '.json', '.yaml', '.yml', '.xml', '.ps1', '.sh', '.bat', '.cmd', '.sql', '.md']);
    const ARCHIVE_EXTS = new Set(['.zip', '.7z', '.rar', '.tar', '.gz', '.bz2', '.xz']);
    const TEXT_EXTS = new Set(['.txt', '.log', '.doc', '.docx', '.xlsx', '.csv', '.pptx']);

    function iconForLocalItem(item = {}) {
        if (item.isDirectory) return { icon: 'ph-folder', color: '#f59e0b' };
        const ext = String(item.ext || '').toLowerCase() || ('.' + String(item.name || '').split('.').pop().toLowerCase());
        if (IMAGE_EXTS.has(ext)) return { icon: 'ph-image', color: '#3b82f6' };
        if (ext === '.pdf') return { icon: 'ph-file-pdf', color: '#ef4444' };
        if (CODE_EXTS.has(ext)) return { icon: 'ph-file-code', color: '#10b981' };
        if (ARCHIVE_EXTS.has(ext)) return { icon: 'ph-file-zip', color: '#8b5cf6' };
        if (TEXT_EXTS.has(ext)) return { icon: 'ph-file-text', color: '#0ea5e9' };
        return { icon: 'ph-file', color: '#64748b' };
    }

    const MIME_BY_EXT = {
        '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
        '.webp': 'image/webp', '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.pdf': 'application/pdf',
        '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv', '.json': 'application/json',
        '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.zip': 'application/zip', '.mp4': 'video/mp4'
    };

    function guessLocalFileMime(file) {
        if (file && file.type) return String(file.type);
        const name = String(file && file.name || '').toLowerCase();
        const dot = name.lastIndexOf('.');
        const ext = dot >= 0 ? name.slice(dot) : '';
        return MIME_BY_EXT[ext] || 'application/octet-stream';
    }

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = { iconForLocalItem, guessLocalFileMime };
    }
    if (typeof document === 'undefined' || typeof window === 'undefined') return;

    const pathChips = [];

    function renderChips() {
        const box = document.getElementById('local-path-chips');
        if (!box) return;
        box.hidden = pathChips.length === 0;
        box.innerHTML = '';
        pathChips.forEach((chip, idx) => {
            const el = document.createElement('div');
            el.className = 'local-path-chip' + (chip.isDirectory ? ' is-dir' : '');
            el.title = chip.path;
            el.dataset.path = chip.path;
            const ic = document.createElement('i');
            ic.className = 'ph ' + chip.icon;
            ic.style.color = chip.color;
            const label = document.createElement('span');
            label.className = 'local-path-chip-name';
            label.textContent = chip.name || chip.path;
            const rm = document.createElement('button');
            rm.type = 'button';
            rm.className = 'local-path-chip-remove';
            rm.title = '移除';
            rm.setAttribute('aria-label', '移除 ' + chip.name);
            rm.innerHTML = '<i class="ph ph-x"></i>';
            rm.addEventListener('click', e => {
                e.preventDefault(); e.stopPropagation();
                pathChips.splice(idx, 1);
                renderChips();
            });
            el.append(ic, label, rm);
            box.appendChild(el);
        });
    }

    function getLocalPathChips() {
        return pathChips.map(c => ({ ...c }));
    }

    function clearLocalPathChips() {
        pathChips.length = 0;
        renderChips();
    }

    async function addLocalPaths(rawPaths) {
        if (!window.api || typeof window.api.resolveLocalPathInfo !== 'function') return { added: 0, missing: rawPaths || [] };
        const list = Array.from(new Set((Array.isArray(rawPaths) ? rawPaths : [])
            .map(p => String(p || '').trim().replace(/^["']|["']$/g, ''))
            .filter(p => p && p.length <= 1024))).slice(0, 30);
        if (!list.length) return { added: 0, missing: [] };
        let res = null;
        try { res = await window.api.resolveLocalPathInfo(list); } catch (_) { res = null; }
        const items = res && res.ok && Array.isArray(res.items) ? res.items : [];
        const byInput = new Map(items.map(it => [String(it.input || it.path || ''), it]));
        const existing = new Set(pathChips.map(c => c.path.toLowerCase()));
        const missing = [];
        let added = 0;
        for (const raw of list) {
            const item = items.find(it => String(it.input) === raw) || byInput.get(raw) || items.find(it => String(it.path) === raw);
            if (item && item.exists) {
                if (existing.has(String(item.path).toLowerCase())) continue;
                existing.add(String(item.path).toLowerCase());
                const ic = iconForLocalItem(item);
                pathChips.push({
                    path: item.path || raw,
                    name: item.name || item.path || raw,
                    ext: item.ext || '',
                    isDirectory: !!item.isDirectory,
                    icon: ic.icon,
                    color: ic.color
                });
                added++;
            } else {
                missing.push(raw);
            }
        }
        renderChips();
        return { added, missing };
    }

    function addBlobAttachment(file) {
        const list = document.getElementById('attachments-list');
        const preview = document.getElementById('attachments-preview');
        if (!list || !file) return;
        const reader = new FileReader();
        reader.onload = ev => {
            const item = document.createElement('div');
            item.style.cssText = 'position:relative;width:48px;height:48px;border-radius:var(--radius-sm);overflow:hidden;border:1px solid var(--border-subtle);display:flex;align-items:center;justify-content:center;background:var(--bg-surface-elevated);';
            const isImg = guessLocalFileMime(file).startsWith('image/');
            if (isImg) {
                const img = document.createElement('img');
                img.src = ev.target.result;
                img.style.cssText = 'width:100%;height:100%;object-fit:cover;';
                item.appendChild(img);
            } else {
                const icon = document.createElement('i');
                icon.className = 'ph ph-file';
                icon.style.fontSize = '20px';
                item.appendChild(icon);
            }
            item.dataset.fileName = file.name || 'clipboard-image.png';
            item.dataset.fileType = guessLocalFileMime(file);
            item.dataset.fileSize = String(file.size || 0);
            // Normalise data URL prefix to match the resolved MIME type (some
            // Windows files report empty MIME in FileReader -> application/octet-stream).
            const rawResult = String(ev.target.result || '');
            const mime = guessLocalFileMime(file);
            item.dataset.fileData = rawResult.replace(/^data:[^;]*;base64,/, `data:${mime};base64,`);
            const del = document.createElement('button');
            del.type = 'button';
            del.innerHTML = '<i class="ph ph-trash"></i>';
            del.style.cssText = 'position:absolute;top:2px;right:2px;width:16px;height:16px;border:none;border-radius:50%;background:rgba(0,0,0,0.5);color:white;font-size:10px;display:flex;align-items:center;justify-content:center;cursor:pointer;';
            del.addEventListener('click', e => { e.stopPropagation(); item.remove(); if (!list.children.length && preview) preview.style.display = 'none'; });
            item.appendChild(del);
            list.appendChild(item);
            if (preview) preview.style.display = 'block';
            const input = document.getElementById('message-input');
            if (input) input.dispatchEvent(new Event('input'));
        };
        reader.readAsDataURL(file);
    }

    function looksLikePathsText(text) {
        const lines = String(text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        if (!lines.length || lines.length > 20) return false;
        return lines.every(l => l.length <= 1024 && /^([A-Za-z]:[\\/]|\\\\)/.test(l));
    }

    async function handleDroppedFiles(files, textData) {
        const arr = Array.from(files || []);
        const paths = [];
        const blobs = [];
        for (const f of arr) {
            let p = '';
            try { if (window.api && typeof window.api.getFilePath === 'function') p = window.api.getFilePath(f) || ''; } catch (_) { p = ''; }
            if (p) paths.push(p);
            else blobs.push(f);
        }
        if (textData && textData.trim()) {
            const t = textData.trim();
            if (looksLikePathsText(t)) paths.push(...t.split(/\r?\n/).map(s => s.trim()).filter(Boolean));
            else if (/^([A-Za-z]:[\\/]|\\\\)/.test(t) && t.length <= 1024) paths.push(t);
        }
        if (paths.length) await addLocalPaths(paths);
        for (const b of blobs) addBlobAttachment(b);
    }

    function openLocalPathInputModal() {
        if (document.getElementById('local-path-modal')) return;
        const overlay = document.createElement('div');
        overlay.id = 'local-path-modal';
        overlay.className = 'local-path-modal';
        const panel = document.createElement('div');
        panel.className = 'local-path-modal-panel';
        const h = document.createElement('div');
        h.className = 'local-path-modal-title';
        h.textContent = '添加本地路径';
        const ta = document.createElement('textarea');
        ta.placeholder = '粘贴本地文件或文件夹的完整路径（每行一个），自动解析图标';
        ta.rows = 4;
        const actions = document.createElement('div');
        actions.className = 'local-path-modal-actions';
        const cancel = document.createElement('button');
        cancel.type = 'button'; cancel.className = 'btn btn-ghost btn-sm'; cancel.textContent = '取消';
        const ok = document.createElement('button');
        ok.type = 'button'; ok.className = 'btn btn-primary btn-sm'; ok.textContent = '添加';
        const close = () => overlay.remove();
        cancel.addEventListener('click', close);
        overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
        ok.addEventListener('click', async () => {
            const text = ta.value || '';
            close();
            await addLocalPaths(text.split(/\r?\n/));
        });
        actions.append(cancel, ok);
        panel.append(h, ta, actions);
        overlay.appendChild(panel);
        document.body.appendChild(overlay);
        ta.focus();
    }

    function initLocalPathChips() {
        const area = document.getElementById('input-area');
        const input = document.getElementById('message-input');
        if (area && !area.__localPathDropBound) {
            area.__localPathDropBound = true;
            area.addEventListener('dragover', e => { e.preventDefault(); area.classList.add('composer-drag-over'); });
            area.addEventListener('dragleave', e => { if (!e.relatedTarget || !area.contains(e.relatedTarget)) area.classList.remove('composer-drag-over'); });
            area.addEventListener('drop', e => {
                e.preventDefault();
                area.classList.remove('composer-drag-over');
                const files = e.dataTransfer ? Array.from(e.dataTransfer.files || []) : [];
                const text = e.dataTransfer ? e.dataTransfer.getData('text/plain') : '';
                void handleDroppedFiles(files, text);
            });
        }
        if (input && !input.__localPathPasteBound) {
            input.__localPathPasteBound = true;
            input.addEventListener('paste', e => {
                const cd = e.clipboardData;
                if (!cd) return;
                const files = Array.from(cd.files || []);
                if (files.length) {
                    e.preventDefault();
                    // Some apps put file refs on clipboard.files AND additional
                    // file paths in text/plain: merge both (deduped downstream).
                    const text = cd.getData('text/plain') || '';
                    void handleDroppedFiles(files, looksLikePathsText(text) ? text : '');
                    return;
                }
                const text = cd.getData('text/plain') || '';
                if (looksLikePathsText(text)) {
                    e.preventDefault();
                    void (async () => {
                        const res = await addLocalPaths(text.split(/\r?\n/));
                        if (res.missing && res.missing.length) {
                            const insert = res.missing.join('\n');
                            input.setRangeText(insert, input.selectionStart, input.selectionEnd, 'end');
                            input.dispatchEvent(new Event('input'));
                        }
                    })();
                }
            });
        }
    }

    root.iconForLocalItem = iconForLocalItem;
    root.guessLocalFileMime = guessLocalFileMime;
    root.getLocalPathChips = getLocalPathChips;
    root.clearLocalPathChips = clearLocalPathChips;
    root.addLocalPaths = addLocalPaths;
    root.openLocalPathInputModal = openLocalPathInputModal;
    root.initLocalPathChips = initLocalPathChips;

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initLocalPathChips);
    else setTimeout(initLocalPathChips, 0);
})(typeof window !== 'undefined' ? window : globalThis);
