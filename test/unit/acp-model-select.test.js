'use strict';

const {
    flattenAcpModelOptions,
    parseDefaultModelFromPatchText,
    chooseInitialAcpModel,
    buildModelRetryCandidates,
    isMissingApiKeyError
} = require('../../src/js/main/agent/external/acpModelSelect');

const REAL_CONFIG_OPTIONS = [{
    id: 'model', name: 'Model', category: 'model', type: 'select',
    currentValue: '["deepseek-official","deepseek-v4-flash"]',
    options: [
        { group: 'deepseek-official', name: 'DeepSeek API', options: [{ value: '["deepseek-official","deepseek-v4-flash"]', name: 'deepseek-v4-flash' }] },
        { group: 'deepseek-account', name: 'DeepSeek Account', options: [
            { value: '["deepseek-account","deepseek-flash"]', name: 'DeepSeek-V4.1-Flash' },
            { value: '["deepseek-account","deepseek-v4-pro"]', name: 'DeepSeek-V4-Pro' }
        ] }
    ]
}];

describe('DSH ACP model selection helpers', () => {
    test('parseDefaultModelFromPatchText extracts agent-default-model row only (magpie route)', () => {
        const patch = "- insert:\n    - id: other\n      provider: other-prov\n      model: x\n- id: agent-default-model\n  name: '@deepseek-ai/dsh-agent-default-model'\n  provider: magpie\n  model: auto/kimi-k3.2-flash\n";
        const parsed = parseDefaultModelFromPatchText(patch);
        expect(parsed).toEqual({ provider: 'magpie', model: 'auto/kimi-k3.2-flash', value: '["magpie","auto/kimi-k3.2-flash"]' });
        expect(parseDefaultModelFromPatchText('[]')).toBeNull();
    });

    test('flattenAcpModelOptions flattens grouped select options', () => {
        const m = flattenAcpModelOptions(REAL_CONFIG_OPTIONS);
        expect(m.configId).toBe('model');
        expect(m.currentValue).toBe('["deepseek-official","deepseek-v4-flash"]');
        expect(m.items).toHaveLength(3);
        expect(m.items.map(i => i.name)).toEqual(['deepseek-v4-flash', 'DeepSeek-V4.1-Flash', 'DeepSeek-V4-Pro']);
    });

    test('prefers DSH configured default when available in ACP options, else account route over hardcoded official default', () => {
        // magpie not in ACP options -> falls back to logged-in account route instead of official API default
        const magpieDefault = { provider: 'magpie', model: 'auto/kimi-k3.2-flash', value: '["magpie","auto/kimi-k3.2-flash"]' };
        const pick1 = chooseInitialAcpModel(REAL_CONFIG_OPTIONS, magpieDefault);
        expect(pick1.reason).toBe('account-route');
        expect(pick1.value).toBe('["deepseek-account","deepseek-flash"]');
        expect(pick1.name).toBe('DeepSeek-V4.1-Flash');

        // configured default present in options -> uses DSH configured default first
        const acctDefault = { provider: 'deepseek-account', model: 'deepseek-v4-pro', value: '["deepseek-account","deepseek-v4-pro"]' };
        const pick2 = chooseInitialAcpModel(REAL_CONFIG_OPTIONS, acctDefault);
        expect(pick2.reason).toBe('dsh-config');
        expect(pick2.value).toBe('["deepseek-account","deepseek-v4-pro"]');

        // already on account route (user's own selection) -> don't override
        const acctOptions = JSON.parse(JSON.stringify(REAL_CONFIG_OPTIONS));
        acctOptions[0].currentValue = '["deepseek-account","deepseek-flash"]';
        expect(chooseInitialAcpModel(acctOptions, magpieDefault)).toBeNull();
    });

    test('retry candidates exclude tried values and prioritize account routes; missing key detector precise', () => {
        const cands = buildModelRetryCandidates(REAL_CONFIG_OPTIONS, ['["deepseek-account","deepseek-flash"]']);
        expect(cands.some(c => c.value === '["deepseek-account","deepseek-flash"]')).toBe(false);
        expect(/account/.test(cands[0].value)).toBe(true);
        expect(cands.length).toBeLessThanOrEqual(2);

        const realErr = { code: 'external_rpc_error', rpcMessage: 'Internal error: turn failed: llm-deepseek: no API key for provider route "deepseek-official"; export DEEPSEEK_API_KEY' };
        expect(isMissingApiKeyError(realErr)).toBe(true);
        expect(isMissingApiKeyError({ rpcMessage: 'request timeout after 30s' })).toBe(false);
        expect(isMissingApiKeyError(null)).toBe(false);
    });
});
