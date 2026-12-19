// v2.3 M1: main-process model metadata resolution (llm/capabilities.js).
'use strict';

const cap = require('../../src/js/main/llm/capabilities');

function storeWith(providers) {
    return { get: key => key === 'settings' ? { providers } : undefined };
}

describe('llm/capabilities: resolveModelInfo from store allModels', () => {
    test('resolves canonical v2.3 fields from provider.allModels', () => {
        const provider = {
            id: 'p1',
            allModels: JSON.stringify([{
                id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro',
                contextWindow: 1048576, maxOutputTokens: 128000,
                inputModalities: ['text', 'image'],
                reasoningEfforts: { off: '', low: 'low', high: 'high', max: 'max' },
                defaultEffort: 'high',
                capabilities: { tools: true, vision: true, reasoning: true },
                compat: { thinkingFormat: 'deepseek', maxTokensField: 'max_tokens' },
                supportedParameters: ['temperature', 'top_p', 'max_tokens']
            }])
        };
        const info = cap.resolveModelInfo('p1', 'deepseek-v4-pro', { store: storeWith([provider]) });
        expect(info).toMatchObject({
            found: true, source: 'store', id: 'deepseek-v4-pro',
            contextWindow: 1048576, maxOutputTokens: 128000,
            inputModalities: ['text', 'image'],
            defaultEffort: 'high',
            compat: { thinkingFormat: 'deepseek', maxTokensField: 'max_tokens' },
            capabilities: { tools: true, vision: true, reasoning: true },
            supportedParameters: ['temperature', 'top_p', 'max_tokens']
        });
        expect(info.reasoningEfforts).toEqual({ off: '', low: 'low', high: 'high', max: 'max' });
    });

    test('normalizes legacy fields: context_window/context_length/max_input_tokens/top_provider.max_completion_tokens/architecture.input_modalities', () => {
        const provider = {
            id: 'p1',
            allModels: JSON.stringify([{
                id: 'legacy-model',
                context_window: 32000,
                max_input_tokens: 64000,
                top_provider: { max_completion_tokens: 4096 },
                architecture: { input_modalities: ['text', 'image'] },
                capabilities: { vision: true }
            }])
        };
        const info = cap.resolveModelInfo('p1', 'legacy-model', { store: storeWith([provider]) });
        expect(info.contextWindow).toBe(32000);
        expect(info.maxOutputTokens).toBe(4096);
        expect(info.inputModalities).toEqual(['text', 'image']);
        expect(info.capabilities).toEqual({ vision: true });
    });

    test('underspecified model: defaults to text modality, empty capabilities (tools NOT defaulted true), found:true if entry exists', () => {
        const provider = { id: 'p1', allModels: JSON.stringify([{ id: 'bare-model' }]) };
        const info = cap.resolveModelInfo('p1', 'bare-model', { store: storeWith([provider]) });
        expect(info.found).toBe(true);
        expect(info.inputModalities).toEqual(['text']);
        expect(info.capabilities).toEqual({});
        expect(info.capabilities.tools).toBeUndefined();
        expect(info.contextWindow).toBeUndefined();
        expect(info.maxOutputTokens).toBeUndefined();
        expect(info.compat).toEqual({});
        expect(info.reasoningEfforts).toEqual({});
    });

    test('model missing from the catalog: found:false, unknown capabilities, text modality only', () => {
        const provider = { id: 'p1', allModels: JSON.stringify([{ id: 'other' }]) };
        const info = cap.resolveModelInfo('p1', 'unknown-model', { store: storeWith([provider]) });
        expect(info).toMatchObject({ found: false, source: 'default', inputModalities: ['text'], capabilities: {}, compat: {} });
        expect(info.contextWindow).toBeUndefined();
    });

    test('accepts array/legacy comma-string allModels and matches by name when id is absent', () => {
        const byArray = cap.resolveModelInfo('p1', 'm1', { provider: { id: 'p1', allModels: [{ id: 'm1', contextWindow: 8192 }] } });
        expect(byArray).toMatchObject({ found: true, contextWindow: 8192 });
        const byComma = cap.resolveModelInfo('p1', 'm2', { provider: { id: 'p1', allModels: 'm1, m2' } });
        expect(byComma).toMatchObject({ found: true, id: 'm2' });
        const byName = cap.resolveModelInfo('p1', 'Display Name', { provider: { id: 'p1', allModels: [{ id: 'req-id', name: 'Display Name' }] } });
        expect(byName.id).toBe('req-id');
    });

    test('capabilities.vision=true implies image modality; explicit inputModalities wins', () => {
        expect(cap.inputModalitiesOf({ capabilities: { vision: true } })).toEqual(['text', 'image']);
        expect(cap.inputModalitiesOf({ capabilities: { vision: false } })).toEqual(['text']);
        expect(cap.inputModalitiesOf({ inputModalities: ['image'] })).toEqual(['image']);
        expect(cap.inputModalitiesOf({ architecture: { input_modalities: ['text', 'audio'] } })).toEqual(['text', 'audio']);
        expect(cap.inputModalitiesOf({})).toEqual(['text']);
    });
});

describe('llm/capabilities: model entry whitelist / normalization', () => {
    test('whitelistModelEntry keeps declared fields, drops unknown renderer fields, normalizes numbers/modalities/compat', () => {
        const entry = cap.whitelistModelEntry({
            id: ' m1 ', name: ' Model 1 ', contextWindow: '8192', maxOutputTokens: 4096.9,
            inputModalities: ['TEXT', 'Image'], capabilities: { tools: true, vision: false, bogus: 1 },
            compat: { maxTokensField: 'max_completion_tokens', systemRole: 'developer', unknown: true },
            reasoningEfforts: { off: '', low: 'low', 'bad key': 'x' },
            injected: 'evil', __proto__: { polluted: true }
        });
        expect(entry).toMatchObject({
            id: 'm1', name: 'Model 1', contextWindow: 8192, maxOutputTokens: 4096,
            inputModalities: ['text', 'image'],
            capabilities: { tools: true, vision: false },
            compat: { maxTokensField: 'max_completion_tokens', systemRole: 'developer' }
        });
        expect(entry.reasoningEfforts).toEqual({ off: '', low: 'low' });
        expect(entry).not.toHaveProperty('injected');
        expect(Object.prototype.hasOwnProperty.call(entry, '__proto__')).toBe(false);
        expect(Object.getPrototypeOf(entry)).toBe(Object.prototype);
    });

    test('normalizeAllModels returns a canonical JSON string and dedupes ids', () => {
        const json = cap.normalizeAllModels([
            { id: 'a', context_window: 1000 },
            { id: 'a', name: 'dup' },
            'b',
            { name: 'only-name' },
            null
        ]);
        const parsed = JSON.parse(json);
        expect(parsed.map(m => m.id)).toEqual(['a', 'b', 'only-name']);
        expect(parsed[0].context_window).toBe(1000);
        expect(parsed[1]).toEqual({ id: 'b', name: 'b' });
    });

    test('invalid numbers/modalities are dropped, not stored', () => {
        const entry = cap.whitelistModelEntry({ id: 'x', contextWindow: -5, maxOutputTokens: 'abc', inputModalities: [], compat: { maxTokensField: 'bogus' } });
        expect(entry).toEqual({ id: 'x', name: 'x' });
    });
});
