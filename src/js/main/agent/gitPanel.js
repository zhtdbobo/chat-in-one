// Read-only Git helpers for the right sidebar panel. All git commands run with
// argv arrays (no shell), fixed read-only subcommands, a timeout and the
// main-process-resolved workspace path. File paths are validated to stay inside
// that workspace before being passed after `--`.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const MAX_GIT_FILES = 500;
const MAX_DIFF_CHARS = 120000;
const MAX_UNTRACKED_PREVIEW_BYTES = 256 * 1024;

function defaultExecFile(cmd, args, options) {
    return new Promise(resolve => {
        execFile(cmd, args, options, (err, stdout, stderr) => {
            const code = err ? (typeof err.code === 'number' ? err.code : 127) : 0;
            resolve({
                code,
                stdout: String(stdout || ''),
                stderr: String(stderr || (err && err.message) || '')
            });
        });
    });
}

async function runGit(args, cwd, execFileImpl) {
    const execImpl = execFileImpl || defaultExecFile;
    try {
        return await execImpl('git', args, {
            cwd, windowsHide: true, timeout: 8000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8'
        });
    } catch (error) {
        return { code: 127, stdout: '', stderr: String(error?.message || error) };
    }
}

function parseBranchHeader(header) {
    const text = String(header || '').replace(/^##\s*/, '').trim();
    let branch = text.split('...')[0].split(' ')[0] || '';
    if (/^No commits yet on\s+/i.test(text)) branch = text.replace(/^No commits yet on\s+/i, '').trim().split(/\s+/)[0] || branch;
    else if (/^Initial commit on\s+/i.test(text)) branch = text.replace(/^Initial commit on\s+/i, '').trim().split(/\s+/)[0] || branch;
    const aheadMatch = text.match(/ahead\s+(\d+)/);
    const behindMatch = text.match(/behind\s+(\d+)/);
    return {
        branch: branch || 'HEAD',
        ahead: aheadMatch ? Number(aheadMatch[1]) : 0,
        behind: behindMatch ? Number(behindMatch[1]) : 0
    };
}

function parsePorcelainStatusZ(raw) {
    const tokens = String(raw || '').split('\0');
    const branchInfo = tokens[0] && tokens[0].startsWith('## ')
        ? parseBranchHeader(tokens.shift())
        : { branch: 'HEAD', ahead: 0, behind: 0 };
    const files = [];
    for (let i = 0; i < tokens.length; i++) {
        const entry = tokens[i];
        if (!entry || entry.length < 4) continue;
        const status = entry.slice(0, 2);
        const relPath = entry.slice(3);
        if (status[0] === 'R' || status[0] === 'C' || status[1] === 'R' || status[1] === 'C') {
            // Next NUL-separated token is the original path; skip it.
            i += 1;
        }
        if (files.length < MAX_GIT_FILES) files.push({ status: status.trim() || status, rawStatus: status, path: relPath });
    }
    return { ...branchInfo, files };
}

async function getWorkspaceGitStatus({ workspacePath, execFileImpl } = {}) {
    if (!workspacePath || typeof workspacePath !== 'string') {
        return { ok: false, code: 'invalid_workspace', error: '缺少工作区路径', isRepo: false, files: [] };
    }
    try { if (!fs.statSync(workspacePath).isDirectory()) throw new Error('not dir'); }
    catch (_) { return { ok: false, code: 'workspace_missing', error: '工作区目录不存在', isRepo: false, files: [] }; }

    const inside = await runGit(['rev-parse', '--is-inside-work-tree'], workspacePath, execFileImpl);
    if (inside.code !== 0 || !String(inside.stdout).includes('true')) {
        const msg = String(inside.stderr || '');
        if (inside.code === 127 || /not recognized|ENOENT|找不到/i.test(msg)) {
            return { ok: false, code: 'git_unavailable', error: '未检测到可用的 git 命令', isRepo: false, files: [] };
        }
        return { ok: true, isRepo: false, branch: '', files: [] };
    }
    const status = await runGit(['status', '--porcelain=v1', '-z', '--branch', '--untracked-files=normal'], workspacePath, execFileImpl);
    if (status.code !== 0) {
        return { ok: false, code: 'git_error', error: String(status.stderr || 'git status 失败').slice(0, 200), isRepo: true, files: [] };
    }
    const raw = String(status.stdout || '');
    const parsed = parsePorcelainStatusZ(raw);
    return { ok: true, isRepo: true, ...parsed, clean: parsed.files.length === 0 };
}

function resolveContainedPath(workspacePath, relPath) {
    if (typeof relPath !== 'string' || !relPath.trim() || relPath.length > 600 || relPath.includes('\0')) return null;
    if (path.isAbsolute(relPath)) return null;
    const normalizedInput = relPath.replace(/\\/g, '/');
    if (normalizedInput.split('/').includes('..')) return null;
    const root = path.resolve(workspacePath);
    const abs = path.resolve(root, relPath);
    const same = process.platform === 'win32' ? abs.toLowerCase() === root.toLowerCase() : abs === root;
    const inside = process.platform === 'win32'
        ? abs.toLowerCase().startsWith(root.toLowerCase() + path.sep)
        : abs.startsWith(root + path.sep);
    if (same || !inside) return null;
    return abs;
}

async function getWorkspaceFileDiff({ workspacePath, relPath, execFileImpl } = {}) {
    if (!workspacePath || typeof workspacePath !== 'string') return { ok: false, error: '缺少工作区路径' };
    const abs = resolveContainedPath(workspacePath, relPath);
    if (!abs) return { ok: false, code: 'invalid_path', error: '文件路径无效或超出工作区' };
    const gitPath = relPath.replace(/\\/g, '/');
    let res = await runGit(['diff', '--no-color', '--unified=3', 'HEAD', '--', gitPath], workspacePath, execFileImpl);
    if (res.code !== 0) {
        res = await runGit(['diff', '--no-color', '--unified=3', '--', gitPath], workspacePath, execFileImpl);
    }
    let text = String(res.stdout || '');
    let note = '';
    if (!text.trim()) {
        try {
            const st = fs.statSync(abs);
            if (st.isFile() && st.size <= MAX_UNTRACKED_PREVIEW_BYTES) {
                const content = fs.readFileSync(abs, 'utf8').slice(0, 60000);
                note = '（新文件或未跟踪文件内容预览）\n';
                text = content;
            }
        } catch (_) { /* unreadable or binary */ }
    }
    const truncated = text.length > MAX_DIFF_CHARS;
    const diff = note + (truncated ? text.slice(0, MAX_DIFF_CHARS) + '\n…（diff 过长已截断）' : text);
    return { ok: true, path: gitPath, diff: diff || '（当前没有可显示的文本 diff）', truncated };
}

module.exports = {
    MAX_GIT_FILES,
    parseBranchHeader,
    parsePorcelainStatusZ,
    resolveContainedPath,
    getWorkspaceGitStatus,
    getWorkspaceFileDiff
};
