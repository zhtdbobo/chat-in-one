// Line-level diff for approval previews. Pure functions, no I/O.
// M1 only needs the helper for unit tests; M2 wires it into write/edit approval.

const DEFAULT_MAX_LINES = 200;
const DEFAULT_MAX_BYTES = 16384;
const DEFAULT_CONTEXT_LINES = 2;

function splitLines(text) {
    const value = String(text ?? '');
    if (!value) return [];
    const normalized = value.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = normalized.split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    return lines;
}

// Classic LCS diff producing operations: { type:'equal'|'add'|'remove', text }.
// Inputs in this app are text files; a cap on the LCS table keeps memory bounded
// (very large inputs fall back to a whole-file replace preview).
function diffLines(oldText, newText, options = {}) {
    const a = Array.isArray(oldText) ? oldText : splitLines(oldText);
    const b = Array.isArray(newText) ? newText : splitLines(newText);
    const maxCells = Number(options.maxCells) > 0 ? Number(options.maxCells) : 4_000_000;
    if (a.length * b.length > maxCells) {
        return [
            ...a.map(text => ({ type: 'remove', text })),
            ...b.map(text => ({ type: 'add', text }))
        ];
    }
    const rows = a.length + 1;
    const cols = b.length + 1;
    const table = new Uint32Array(rows * cols);
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            table[i * cols + j] = a[i] === b[j]
                ? table[(i + 1) * cols + j + 1] + 1
                : Math.max(table[(i + 1) * cols + j], table[i * cols + j + 1]);
        }
    }
    const operations = [];
    let i = 0, j = 0;
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) {
            operations.push({ type: 'equal', text: a[i] });
            i++; j++;
        } else if (table[(i + 1) * cols + j] >= table[i * cols + j + 1]) {
            operations.push({ type: 'remove', text: a[i++] });
        } else {
            operations.push({ type: 'add', text: b[j++] });
        }
    }
    while (i < a.length) operations.push({ type: 'remove', text: a[i++] });
    while (j < b.length) operations.push({ type: 'add', text: b[j++] });
    return operations;
}

function countDiffStats(operations) {
    let additions = 0, deletions = 0;
    for (const operation of operations) {
        if (operation.type === 'add') additions++;
        else if (operation.type === 'remove') deletions++;
    }
    return { additions, deletions };
}

// Build a bounded preview: context lines around changes, unified-style prefixes
// (" " / "+" / "-"), with line numbers for both sides. Returns
// { additions, deletions, lines:[{type, text, oldLine?, newLine?}], truncated }.
function createDiffPreview(oldText, newText, options = {}) {
    const maxLines = Number(options.maxLines) > 0 ? Number(options.maxLines) : DEFAULT_MAX_LINES;
    const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : DEFAULT_MAX_BYTES;
    const context = Number.isInteger(options.context) && options.context >= 0 ? options.context : DEFAULT_CONTEXT_LINES;
    const operations = diffLines(oldText, newText, options);
    const { additions, deletions } = countDiffStats(operations);
    if (options.statsOnly) return { additions, deletions, lines: [], truncated: false };

    // Index of operations that are changed; keep context around them.
    const keep = new Uint8Array(operations.length);
    operations.forEach((operation, index) => {
        if (operation.type === 'equal') return;
        const start = Math.max(0, index - context);
        const end = Math.min(operations.length - 1, index + context);
        for (let k = start; k <= end; k++) keep[k] = 1;
    });
    const lines = [];
    let oldLine = 0, newLine = 0, bytes = 0, truncated = false, omitted = 0;
    for (let index = 0; index < operations.length; index++) {
        const operation = operations[index];
        if (operation.type !== 'add') oldLine++;
        if (operation.type !== 'remove') newLine++;
        if (!keep[index]) { omitted++; continue; }
        if (lines.length >= maxLines) { truncated = true; omitted++; continue; }
        const lineBytes = Buffer.byteLength(operation.text, 'utf8') + 1;
        if (bytes + lineBytes > maxBytes) { truncated = true; omitted++; continue; }
        bytes += lineBytes;
        if (operation.type === 'equal') lines.push({ type: 'equal', text: operation.text, oldNumber: oldLine, newNumber: newLine, oldLine, newLine });
        else if (operation.type === 'add') lines.push({ type: 'add', text: operation.text, newNumber: newLine, newLine });
        else lines.push({ type: 'remove', text: operation.text, oldNumber: oldLine, oldLine });
    }
    if (omitted > 0) truncated = true;
    return { additions, deletions, lines, truncated };
}

module.exports = {
    DEFAULT_MAX_LINES,
    DEFAULT_MAX_BYTES,
    DEFAULT_CONTEXT_LINES,
    splitLines,
    diffLines,
    countDiffStats,
    createDiffPreview
};
