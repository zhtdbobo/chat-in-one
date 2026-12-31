// Builtin tool registry: OpenAI function schemas, minimal argument validation,
// permission metadata and execution contract.
//
// Tool contract:
//   prepare(args, ctx) -> { ok:true, args:normalizedArgs, target?, ...meta }
//                      | { ok:false, error:{ code, message } }
//   execute(preparedArgs, ctx, prepared) -> result object
// A successful result is { ok:true, ... }; a failure is
// { ok:false, error:{ code, message }, status?: 'timeout' }.
const { createListDirTool, createReadFileTool, createWriteFileTool, createEditFileTool } = require('./filesystem');
const { createGrepTool } = require('./search');
const { createFetchTool } = require('./web');
const { createWebBrowserTool } = require('./webBrowser');
const { createCommandTool } = require('./shell');
const { createTodoWriteTool } = require('./plan');
const { createReadSpillTool } = require('./spill');
const { permissionForTool, riskForTool, isMutatingTool } = require('../permissions');

const MAX_TOOL_SCHEMAS = 64;
const MAX_TOOL_SCHEMA_BYTES = 16 * 1024;
const MAX_ARGS_JSON_BYTES = 64 * 1024;
// write_file.content / edit_file strings may be up to 1MB each (arguments JSON
// therefore needs a larger bound than ordinary tools).
const MAX_LARGE_ARGS_JSON_BYTES = 2 * 1024 * 1024;

function argsLimitForTool(toolName) {
    return toolName === 'write_file' || toolName === 'edit_file' ? MAX_LARGE_ARGS_JSON_BYTES : MAX_ARGS_JSON_BYTES;
}

function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function typeOf(value) {
    if (Array.isArray(value)) return 'array';
    if (value === null) return 'null';
    if (Number.isInteger(value)) return 'integer';
    return typeof value;
}

function matchesType(value, expected) {
    if (!expected) return true;
    switch (expected) {
        case 'string': return typeof value === 'string';
        case 'boolean': return typeof value === 'boolean';
        case 'number': return typeof value === 'number' && Number.isFinite(value);
        case 'integer': return typeof value === 'number' && Number.isInteger(value);
        case 'object': return isPlainObject(value);
        case 'array': return Array.isArray(value);
        default: return true;
    }
}

function validateArguments(definition, args) {
    if (!isPlainObject(args)) {
        return { ok: false, error: { code: 'invalid_arguments', message: '工具参数必须是 JSON 对象' } };
    }
    const schema = definition?.parameters || {};
    const properties = schema.properties || {};
    for (const key of Array.isArray(schema.required) ? schema.required : []) {
        if (args[key] === undefined) {
            return { ok: false, error: { code: 'invalid_arguments', message: '缺少必填参数：' + key } };
        }
    }
    for (const [key, value] of Object.entries(args)) {
        if (value === undefined) continue;
        const property = properties[key];
        if (!property) continue; // unknown extra keys are ignored by tools
        if (property.type && !matchesType(value, property.type)) {
            return { ok: false, error: { code: 'invalid_arguments', message: '参数 ' + key + ' 类型错误，应为 ' + property.type + '（实际为 ' + typeOf(value) + '）' } };
        }
    }
    return { ok: true };
}

// Parses the model-supplied JSON argument string. The byte bound is checked
// before JSON.parse; large-content tools get the 2MB bound.
function parseToolArgs(rawArgs, options = {}) {
    const source = rawArgs == null ? '' : String(rawArgs);
    const toolName = typeof options === 'string' ? options : options?.toolName;
    const maxBytes = Number(options?.maxBytes) > 0 ? Number(options.maxBytes)
        : (toolName ? argsLimitForTool(toolName) : MAX_ARGS_JSON_BYTES);
    if (Buffer.byteLength(source, 'utf8') > maxBytes) {
        const label = maxBytes >= 1024 * 1024 ? Math.round(maxBytes / 1024 / 1024) + 'MB' : Math.round(maxBytes / 1024) + 'KB';
        return { ok: false, error: { code: 'invalid_arguments', message: '工具参数超过 ' + label + ' 上限' } };
    }
    if (!source.trim()) return { ok: true, args: {} };
    let parsed;
    try { parsed = JSON.parse(source); }
    catch (error) { return { ok: false, error: { code: 'invalid_arguments', message: '工具参数不是合法 JSON：' + (error.message || '') } }; }
    if (!isPlainObject(parsed)) return { ok: false, error: { code: 'invalid_arguments', message: '工具参数必须是 JSON 对象' } };
    return { ok: true, args: parsed };
}

function createToolRegistry(options = {}) {
    const definitions = [
        createListDirTool(),
        createReadFileTool(),
        createWriteFileTool(),
        createEditFileTool(),
        createGrepTool(),
        createFetchTool(),
        createWebBrowserTool(),
        createCommandTool(),
        createTodoWriteTool(),
        createReadSpillTool(),
        ...(Array.isArray(options.extraTools) ? options.extraTools : [])
    ];
    const byName = new Map();
    // PA-A6: duplicate or invalid tools are reported, never silently dropped —
    // a name collision (MCP namespace vs builtin, two MCP servers, a malformed
    // definition) must be visible to the run as a notice.
    const dropped = [];
    for (const definition of definitions) {
        if (!definition || typeof definition.name !== 'string' || !definition.name) {
            const label = definition && typeof definition.name === 'string' ? definition.name : String(definition?.title || definition?.name || '(invalid)');
            dropped.push({ name: label, source: 'builtin', reason: 'invalid_definition', title: String(definition?.title || label) });
            continue;
        }
        if (byName.has(definition.name)) {
            dropped.push({ name: definition.name, source: definition.source || 'builtin', reason: 'duplicate_name', title: String(definition.title || definition.name) });
            continue;
        }
        byName.set(definition.name, definition);
    }
    function list() {
        return Array.from(byName.values());
    }
    function lookup(name) {
        return typeof name === 'string' ? byName.get(name) || null : null;
    }
    function toolSchemas() {
        const schemas = [];
        for (const definition of list()) {
            if (schemas.length >= MAX_TOOL_SCHEMAS) break;
            const schema = {
                type: 'function',
                function: {
                    name: definition.name,
                    description: definition.description || '',
                    parameters: definition.parameters || { type: 'object', properties: {} }
                }
            };
            if (Buffer.byteLength(JSON.stringify(schema), 'utf8') > MAX_TOOL_SCHEMA_BYTES) continue;
            schemas.push(schema);
        }
        return schemas;
    }
    function validate(name, args) {
        const definition = lookup(name);
        if (!definition) return { ok: false, error: { code: 'unknown_tool', message: '未知工具：' + name } };
        return validateArguments(definition, args);
    }
    return {
        list,
        names: () => list().map(definition => definition.name),
        lookup,
        toolSchemas,
        validate,
        // PA-A6: the tools the registry refused to build (duplicates/invalid).
        droppedTools: () => dropped.map(item => ({ ...item })),
        permissionFor: definition => permissionForTool(definition),
        riskFor: definition => riskForTool(definition),
        isMutating: nameOrDefinition => isMutatingTool(typeof nameOrDefinition === 'string' ? lookup(nameOrDefinition) : nameOrDefinition)
    };
}

module.exports = {
    MAX_TOOL_SCHEMAS,
    MAX_TOOL_SCHEMA_BYTES,
    MAX_ARGS_JSON_BYTES,
    MAX_LARGE_ARGS_JSON_BYTES,
    argsLimitForTool,
    validateArguments,
    parseToolArgs,
    createToolRegistry
};
