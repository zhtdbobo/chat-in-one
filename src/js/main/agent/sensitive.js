// Sensitive credential/private-key paths that automatic read-only tools must
// never read (hard main-process block, independent of model instructions).

const SENSITIVE_DIR_SEGMENTS = new Set([
    '.ssh', '.aws', '.config', '.gnupg', '.kube', '.docker', '.azure', '.gcloud', '.npm'
]);

const SENSITIVE_BASENAMES = new Set([
    '.npmrc', '.yarnrc', '.yarnrc.yml', '.git-credentials', '.netrc', '.pypirc',
    '.htpasswd', '.dockercfg', '.env', '.env.local', '.credentials', 'credentials',
    'credentials.json', '.npmrc.bak'
]);

const SENSITIVE_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.ppk', '.kdbx'];
// Public example env files carry no secrets and may be read.
const ENV_TEMPLATE_PATTERN = /(^|\/)\.env(\.[^/]+)?\.(example|sample|template)$/i;
const PRIVATE_KEY_NAME_PATTERN = /^id_(rsa|dsa|ecdsa|ed25519)(\..*)?$/i;

function normalizeRelative(relativePath) {
    return String(relativePath ?? '').replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '').toLowerCase();
}

function isSensitivePath(relativePath) {
    const normalized = normalizeRelative(relativePath);
    if (!normalized || normalized === '.') return false;
    if (ENV_TEMPLATE_PATTERN.test(normalized)) return false;
    const segments = normalized.split('/').filter(Boolean);
    if (segments.some(segment => SENSITIVE_DIR_SEGMENTS.has(segment))) return true;
    const name = segments[segments.length - 1];
    if (SENSITIVE_BASENAMES.has(name)) return true;
    if (name === '.env' || name.startsWith('.env.')) return true;
    if (SENSITIVE_EXTENSIONS.some(extension => name.endsWith(extension))) return true;
    if (PRIVATE_KEY_NAME_PATTERN.test(name)) return true;
    if (/^credentials(\..+)?$/.test(name)) return true;
    if (/^(service[-_]?account|secret|secrets)(\..+)?\.(json|ya?ml|txt)$/.test(name)) return true;
    return false;
}

function isSensitiveDirectory(relativePath) {
    const normalized = normalizeRelative(relativePath);
    if (!normalized || normalized === '.') return false;
    const segments = normalized.split('/').filter(Boolean);
    return segments.some(segment => SENSITIVE_DIR_SEGMENTS.has(segment));
}

function sensitiveFileError(relativePath) {
    return {
        ok: false,
        error: {
            code: 'sensitive_file_blocked',
            message: '该路径属于敏感凭据/密钥文件，Agent 只读工具已拒绝访问：' + normalizeRelative(relativePath)
        }
    };
}

module.exports = {
    SENSITIVE_DIR_SEGMENTS,
    SENSITIVE_BASENAMES,
    SENSITIVE_EXTENSIONS,
    isSensitivePath,
    isSensitiveDirectory,
    sensitiveFileError,
    normalizeRelative
};
