// v2.3 M3: model-level reasoning effort + gateway compat switches.
// Covers the pure reasoning resolver, the adapter body construction and the
// model-level reasoning echo switch (no model-name hardcoding anywhere).
'use strict';

const reasoning = require('../../src/js/main/llm/reasoning');
const capabilities = require('../../src/js/main/llm/capabilities');
const adapter = require('../../src/js/main/llm/adapters/openaiCompletions');
const providerCompat = require('../../src/js/main/agent/providerCompat');
const { buildSamplingRequestConfig } = require('../../src/js/modelParameters');

describe('llm/reasoning: resolveReasoningConfig', () => {
    const deepseekModel = {
        id: 'deepseek-v4',
        reasoningEfforts: { off: '', low: 'low', high: 'high', max: 'max' },
        compat: { thinkingFormat: 'deepseek' }
    };

    test('declared level maps to reasoning_effort and the deepseek thinking switch', () => {
        const config = reasoning.resolveReasoningConfig({ modelInfo: deepseekModel, reasoningEffort: 'high' });
        expect(config.ok).toBe(true);
        expect(config.effort).toBe('high');
        expect(config.fields).toEqual({ reasoning_effort: 'high', thinking: { type: 'enabled' } });
        expect(config.hasThinking).toBe(true);
    });

    test('off sends the deepseek disable switch and no reasoning_effort value', () => {
        const config = reasoning.resolveReasoningConfig({ modelInfo: deepseekModel, reasoningEffort: 'off' });
        expect(config.ok).toBe(true);
        expect(config.fields).toEqual({ thinking: { type: 'disabled' } });
    });

    test('an undeclared level is rejected before any network I/O', () => {
        const config = reasoning.resolveReasoningConfig({ modelInfo: deepseekModel, reasoningEffort: 'turbo' });
        expect(config.ok).toBe(false);
        expect(config.code).toBe('UNSUPPORTED_REASONING_EFFORT');
        expect(config.fields).toEqual({});
        const noEfforts = reasoning.resolveReasoningConfig({ modelInfo: { id: 'plain' }, reasoningEffort: 'high' });
        expect(noEfforts).toMatchObject({ ok: false, code: 'UNSUPPORTED_REASONING_EFFORT' });
    });

    test('generic reasoning_effort mapping without thinkingFormat; defaultEffort applies when nothing is selected', () => {
        const model = { id: 'm', reasoningEfforts: { low: 'low', high: 'high' }, defaultEffort: 'low' };
        expect(reasoning.resolveReasoningConfig({ modelInfo: model }).fields).toEqual({ reasoning_effort: 'low' });
        expect(reasoning.resolveReasoningConfig({ modelInfo: model, reasoningEffort: 'high' }).fields).toEqual({ reasoning_effort: 'high' });
    });

    test('enableThinking:false maps to off when declared; suppresses fields otherwise', () => {
        expect(reasoning.resolveReasoningConfig({ modelInfo: deepseekModel, enableThinking: false }).fields)
            .toEqual({ thinking: { type: 'disabled' } });
        const noOff = { id: 'm', reasoningEfforts: { low: 'low', high: 'high' } };
        expect(reasoning.resolveReasoningConfig({ modelInfo: noOff, enableThinking: false }).fields).toEqual({});
        // deepseek gateway without declared levels: legacy toggle still enables thinking
        expect(reasoning.resolveReasoningConfig({ modelInfo: { id: 'x', compat: { thinkingFormat: 'deepseek' } }, enableThinking: true }).fields)
            .toEqual({ thinking: { type: 'enabled' } });
    });

    test('no model metadata: no reasoning fields for any model name (kimi hardcode removed)', () => {
        expect(buildSamplingRequestConfig('kimi-k2.6')).toEqual({});
        expect(reasoning.resolveReasoningConfig({ modelInfo: null, enableThinking: true }).fields).toEqual({});
    });
});

describe('llm/reasoning: compat switches applied to messages/tools', () => {
    test('systemRole developer renames only system messages', () => {
        const messages = [
            { role: 'system', content: 'sys' },
            { role: 'user', content: 'hi' }
        ];
        const out = reasoning.applyCompatToMessages(messages, { systemRole: 'developer' });
        expect(out[0].role).toBe('developer');
        expect(out[1].role).toBe('user');
        expect(messages[0].role).toBe('system'); // input not mutated
    });

    test('requiresNonNullAssistantContent replaces null content with empty string', () => {
        const out = reasoning.applyCompatToMessages([{ role: 'assistant', content: null, tool_calls: [] }], { requiresNonNullAssistantContent: true });
        expect(out[0].content).toBe('');
    });

    test('requiresToolResultName copies the tool name from the preceding tool_calls', () => {
        const messages = [
            { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
            { role: 'tool', tool_call_id: 'c1', content: '{}' }
        ];
        const out = reasoning.applyCompatToMessages(messages, { requiresToolResultName: true });
        expect(out[1].name).toBe('read_file');
        expect(messages[1]).not.toHaveProperty('name');
    });

    test('requiresAssistantAfterToolResult inserts an empty assistant message only when missing', () => {
        const needs = reasoning.applyCompatToMessages([
            { role: 'user', content: 'q' },
            { role: 'tool', tool_call_id: 'c1', content: '{}' }
        ], { requiresAssistantAfterToolResult: true });
        expect(needs.map(m => m.role)).toEqual(['user', 'tool', 'assistant']);
        const ok = reasoning.applyCompatToMessages([
            { role: 'tool', tool_call_id: 'c1', content: '{}' },
            { role: 'assistant', content: 'answer' }
        ], { requiresAssistantAfterToolResult: true });
        expect(ok.map(m => m.role)).toEqual(['tool', 'assistant']);
    });

    test('requiresThinkingAsText folds reasoning_content into content', () => {
        const out = reasoning.applyCompatToMessages([{ role: 'assistant', content: 'ans', reasoning_content: 'why' }], { requiresThinkingAsText: true });
        expect(out[0].content).toBe('ans\nwhy');
        expect(out[0]).not.toHaveProperty('reasoning_content');
    });

    test('supportsStrictTools adds strict:true to tool definitions', () => {
        const tools = [{ type: 'function', function: { name: 'read_file', parameters: {} } }];
        const out = reasoning.applyCompatToTools(tools, { supportsStrictTools: true });
        expect(out[0].function.strict).toBe(true);
        expect(tools[0].function).not.toHaveProperty('strict');
        expect(reasoning.applyCompatToTools(tools, {})[0].function).not.toHaveProperty('strict');
    });

    test('compat whitelist: unknown keys and bad values are dropped', () => {
        const normalized = capabilities.normalizeCompat({
            maxTokensField: 'max_completion_tokens', systemRole: 'developer',
            thinkingFormat: 'deepseek', requiresReasoningContentOnAssistantMessages: true,
            bogusKey: true, maxTokensFieldBad: 'x'
        });
        expect(normalized).toEqual({
            maxTokensField: 'max_completion_tokens', systemRole: 'developer',
            thinkingFormat: 'deepseek', requiresReasoningContentOnAssistantMessages: true
        });
        expect(capabilities.normalizeCompat({ maxTokensField: 'bogus', systemRole: 'tool' })).toEqual({});
    });
});

describe('llm/adapters/openaiCompletions: body with model metadata + compat', () => {
    test('applies reasoning + compat without mutating inputs; default body unchanged', () => {
        const messages = [
            { role: 'system', content: 'sys' },
            { role: 'user', content: 'hi' }
        ];
        const body = adapter.buildRequestBody({
            modelName: 'm',
            messages,
            tools: [{ type: 'function', function: { name: 't', parameters: {} } }],
            modelInfo: {
                id: 'm',
                reasoningEfforts: { low: 'low', high: 'high' },
                compat: { systemRole: 'developer', maxTokensField: 'max_completion_tokens', supportsStrictTools: true }
            },
            reasoningEffort: 'high',
            max_tokens: 100,
            maxTokenParameter: 'max_tokens'
        });
        expect(body.reasoning_effort).toBe('high');
        expect(body.messages[0].role).toBe('developer');
        expect(body.max_completion_tokens).toBe(100);
        expect(body).not.toHaveProperty('max_tokens');
        expect(body.tools[0].function.strict).toBe(true);
        expect(messages[0].role).toBe('system');
    });

    test('maxTokensField only applies when an explicit output limit was provided', () => {
        const modelInfo = { id: 'm', compat: { maxTokensField: 'max_completion_tokens' } };
        const noLimit = adapter.buildRequestBody({ modelName: 'm', messages: [], modelInfo });
        for (const key of ['max_tokens', 'max_completion_tokens', 'max_output_tokens']) expect(noLimit).not.toHaveProperty(key);
        const limited = adapter.buildRequestBody({ modelName: 'm', messages: [], modelInfo, max_tokens: 50, maxTokenParameter: 'max_tokens' });
        expect(limited.max_completion_tokens).toBe(50);
        expect(limited).not.toHaveProperty('max_tokens');
    });

    test('suppressReasoning removes every reasoning field (degradation rung)', () => {
        const body = adapter.buildRequestBody({
            modelName: 'm', messages: [],
            modelInfo: { id: 'm', reasoningEfforts: { high: 'high' }, compat: { thinkingFormat: 'deepseek' } },
            reasoningEffort: 'high', suppressReasoning: true
        });
        expect(body).not.toHaveProperty('thinking');
        expect(body).not.toHaveProperty('reasoning_effort');
    });

    test('provider-level compat is merged with model compat by resolveModelInfo', () => {
        const provider = {
            id: 'p1',
            compat: { maxTokensField: 'max_tokens', systemRole: 'developer' },
            allModels: JSON.stringify([{ id: 'm', compat: { maxTokensField: 'max_completion_tokens' } }])
        };
        const info = capabilities.resolveModelInfo('p1', 'm', { store: { get: key => key === 'settings' ? { providers: [provider] } : undefined } });
        expect(info.compat).toEqual({ maxTokensField: 'max_completion_tokens', systemRole: 'developer' });
    });
});

describe('providerCompat: model-level reasoning echo switch', () => {
    test('default off; compat.requiresReasoningContentOnAssistantMessages enables per model', () => {
        expect(providerCompat.shouldEchoReasoning('any-model')).toBe(false);
        expect(providerCompat.shouldEchoReasoning('any-model', { compat: {} })).toBe(false);
        expect(providerCompat.shouldEchoReasoning('any-model', { compat: { requiresReasoningContentOnAssistantMessages: true } })).toBe(true);
        expect(providerCompat.shouldEchoReasoning('any-model', { compat: { requiresReasoningContentOnAssistantMessages: false } })).toBe(false);
    });

    test('the legacy set still works when the model does not declare the compat flag', () => {
        providerCompat.ECHO_REASONING_MODELS.add('echo-model');
        try {
            expect(providerCompat.shouldEchoReasoning('echo-model', { compat: {} })).toBe(true);
            expect(providerCompat.shouldEchoReasoning('Echo-Model')).toBe(true);
        } finally { providerCompat.ECHO_REASONING_MODELS.delete('echo-model'); }
    });
});
