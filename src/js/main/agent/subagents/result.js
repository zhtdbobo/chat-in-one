// v2.4 A: bounded SubagentResult assembly (pure functions, no I/O).
// The full child transcript stays in the child run JSONL; only a bounded
// output/diagnostic is ever returned to the parent model (arch §3.5 / §7.4).
const providerSchema = require('../../llm/providerSchema');

const OUTPUT_MAX_CHARS = 8000;
const DIAGNOSTIC_MAX_BYTES = 4096;
const MAX_SCHEMA_DEPTH = 8;
const STOP_REASONS = Object.freeze(['completed', 'max_steps', 'budget_exceeded', 'cancelled', 'error', 'interrupted']);

function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeStopReason(reason) {
    return STOP_REASONS.includes(reason) ? reason : 'error';
}

// Character bound (not bytes): keeps the parent tool message readable and the
// JSON valid; a truncated output is flagged so the model knows it is partial.
function boundOutput(value, maxChars = OUTPUT_MAX_CHARS) {
    const text = typeof value === 'string' ? value : (value == null ? '' : String(value));
    const limit = Number.isInteger(maxChars) && maxChars > 0 ? maxChars : OUTPUT_MAX_CHARS;
    if (text.length <= limit) return { output: text, truncated: false };
    return { output: text.slice(0, limit), truncated: true };
}

// Redact first, then cut to a byte bound without splitting a UTF-8 sequence.
function boundDiagnostic(value, options = {}) {
    const maxBytes = Number.isInteger(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : DIAGNOSTIC_MAX_BYTES;
    const secrets = Array.isArray(options.secrets) ? options.secrets : (options.secrets ? [options.secrets] : []);
    let text = typeof value === 'string' ? value : (value == null ? '' : String(value));
    try { text = providerSchema.redactSecrets(text, secrets); } catch (_) { /* redaction is best-effort */ }
    // Strip control characters except tab/newline so the diagnostic stays one
    // bounded block of readable text.
    text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ');
    if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
    let out = '';
    let used = 0;
    for (const ch of text) {
        const size = Buffer.byteLength(ch, 'utf8');
        if (used + size > maxBytes) break;
        out += ch;
        used += size;
    }
    return out;
}

function matchesSchemaType(expected, value) {
    switch (expected) {
        case 'object': return isPlainObject(value);
        case 'array': return Array.isArray(value);
        case 'string': return typeof value === 'string';
        case 'number': return typeof value === 'number' && Number.isFinite(value);
        case 'integer': return Number.isInteger(value);
        case 'boolean': return typeof value === 'boolean';
        case 'null': return value === null;
        default: return true;
    }
}

// Minimal JSON Schema subset used by `outputSchema` (type/required/properties/
// items/enum/additionalProperties). Unknown keywords are ignored; the bound is
// structural, not a general-purpose validator.
function validateStructuredOutput(schema, value, depth = 0) {
    if (!isPlainObject(schema)) return { ok: true };
    if (depth > MAX_SCHEMA_DEPTH) return { ok: false, error: 'schema_too_deep' };
    if (schema.type !== undefined) {
        const types = Array.isArray(schema.type) ? schema.type : [schema.type];
        if (!types.some(type => matchesSchemaType(type, value))) return { ok: false, error: 'type_mismatch' };
    }
    if (Array.isArray(schema.enum) && !schema.enum.some(item => JSON.stringify(item) === JSON.stringify(value))) {
        return { ok: false, error: 'enum_mismatch' };
    }
    if (isPlainObject(value)) {
        if (Array.isArray(schema.required)) {
            for (const key of schema.required) {
                if (typeof key === 'string' && !Object.prototype.hasOwnProperty.call(value, key)) {
                    return { ok: false, error: 'missing_required:' + key };
                }
            }
        }
        const properties = isPlainObject(schema.properties) ? schema.properties : {};
        for (const [key, propSchema] of Object.entries(properties)) {
            if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
            const nested = validateStructuredOutput(propSchema, value[key], depth + 1);
            if (!nested.ok) return { ok: false, error: 'property:' + key + ':' + nested.error };
        }
        if (schema.additionalProperties === false) {
            for (const key of Object.keys(value)) {
                if (!Object.prototype.hasOwnProperty.call(properties, key)) {
                    return { ok: false, error: 'unexpected_property:' + key };
                }
            }
        }
    }
    if (Array.isArray(value) && isPlainObject(schema.items)) {
        for (const item of value) {
            const nested = validateStructuredOutput(schema.items, item, depth + 1);
            if (!nested.ok) return { ok: false, error: 'items:' + nested.error };
        }
    }
    return { ok: true };
}

function normalizeUsage(usage) {
    const source = isPlainObject(usage) ? usage : {};
    const prompt = Number(source.prompt_tokens ?? source.input_tokens);
    const completion = Number(source.completion_tokens ?? source.output_tokens);
    const total = Number(source.total_tokens);
    const promptTokens = Number.isFinite(prompt) && prompt > 0 ? Math.floor(prompt) : 0;
    const completionTokens = Number.isFinite(completion) && completion > 0 ? Math.floor(completion) : 0;
    const totalTokens = Number.isFinite(total) && total > 0 ? Math.floor(total) : promptTokens + completionTokens;
    return { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: totalTokens };
}

// Builds the bounded SubagentResult returned to the parent (arch §3.5).
// ok is true only for a completed child whose structured output (if a schema
// was requested) validated. A schema mismatch never leaks the raw text into
// `structured` (AC-10).
function buildSubagentResult(input = {}) {
    const source = isPlainObject(input) ? input : {};
    const bounded = boundOutput(source.output);
    let stopReason = normalizeStopReason(source.stopReason || 'completed');
    let ok = source.ok !== false && stopReason === 'completed';
    let structured;
    let diagnostic = source.diagnostic ? boundDiagnostic(source.diagnostic, { secrets: source.secrets }) : '';
    if (isPlainObject(source.outputSchema)) {
        if (source.structured === undefined || source.structured === null) {
            ok = false;
            stopReason = 'error';
            structured = undefined;
            diagnostic = diagnostic || 'output_schema_mismatch';
        } else {
            const validation = validateStructuredOutput(source.outputSchema, source.structured);
            if (!validation.ok) {
                ok = false;
                stopReason = 'error';
                structured = undefined;
                diagnostic = 'output_schema_mismatch';
            } else {
                structured = source.structured;
            }
        }
    } else if (source.structured !== undefined) {
        structured = source.structured;
    }
    if (!ok && stopReason === 'completed') diagnostic = diagnostic || 'subagent_failed';
    const durationMs = Number(source.durationMs);
    const result = {
        ok,
        output: bounded.output,
        ...(bounded.truncated ? { truncated: true } : {}),
        ...(structured !== undefined ? { structured } : {}),
        ...(diagnostic ? { diagnostic } : {}),
        stopReason,
        subagentId: typeof source.subagentId === 'string' ? source.subagentId.slice(0, 80) : '',
        runId: typeof source.runId === 'string' ? source.runId.slice(0, 80) : '',
        name: typeof source.name === 'string' ? source.name.slice(0, 80) : '',
        durationMs: Number.isFinite(durationMs) && durationMs > 0 ? Math.floor(durationMs) : 0,
        usage: normalizeUsage(source.usage)
    };
    return result;
}

module.exports = {
    OUTPUT_MAX_CHARS,
    DIAGNOSTIC_MAX_BYTES,
    STOP_REASONS,
    normalizeStopReason,
    boundOutput,
    boundDiagnostic,
    validateStructuredOutput,
    normalizeUsage,
    buildSubagentResult
};
