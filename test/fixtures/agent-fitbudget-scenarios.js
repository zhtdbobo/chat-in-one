// v2.5 C: shared fitBudget inputs for the AC-17 snapshot comparison test.
// The snapshot in agent-fitbudget-v2.4.0.json was captured from v2.4.0
// (HEAD 932d953, before the actions/oldResultsTrimmed statistics were added).
'use strict';

function buildFitBudgetScenarios() {
    const call = (id, text) => ({
        role: 'assistant', content: text,
        tool_calls: [{ id, type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } }]
    });
    const tool = (id, content) => ({ role: 'tool', tool_call_id: id, content });
    const messages = [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'OLD-QUESTION' },
        { role: 'assistant', content: 'OLD-CHAT-MARK ' + 'old '.repeat(200) },
        call('oldc', 'OLD-STEP'),
        tool('oldc', 'O'.repeat(6000)),
        { role: 'user', content: 'CURRENT-REQUEST' },
        call('s1', 'n1'),
        tool('s1', 'A'.repeat(6000)),
        call('s2', 'n2'),
        tool('s2', 'B'.repeat(6000)),
        call('s3', 'n3'),
        tool('s3', 'C'.repeat(6000))
    ];
    const baseOptions = { outputReserve: 1, safetyRatio: 0, toolSchemaTokens: 0, currentRunStart: 6 };
    const scenarios = [
        { name: 'no_trim', messages, options: { ...baseOptions, contextWindowTokens: 100000 } },
        { name: 'unknown_window', messages, options: { ...baseOptions, contextWindowTokens: 0 } }
    ];
    // A grid of reductions against the estimated input size: each point lands
    // on a different trimming phase (stub/fold current/old, drop, shrink, fold latest).
    const grid = [300, 700, 1200, 1800, 2500, 3200, 4000, 5000, 6500, 8000, 10000, 13000, 17000, 22000, 28000, 36000];
    for (const reduction of grid) {
        scenarios.push({
            name: 'grid_' + reduction,
            messages,
            options: { ...baseOptions, reduction }
        });
    }
    // Second shape: two current-run tool steps only (no old run), for the
    // current-run stub/fold and latest-step shrink/fold paths.
    const currentOnly = [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'CURRENT-ONLY' },
        call('c1', 'step1'),
        tool('c1', 'D'.repeat(5000)),
        call('c2', 'step2'),
        tool('c2', 'E'.repeat(5000))
    ];
    for (const reduction of [200, 900, 1600, 2500, 4000, 7000, 11000, 16000]) {
        scenarios.push({
            name: 'current_only_' + reduction,
            messages: currentOnly,
            options: { ...baseOptions, currentRunStart: 2, reduction }
        });
    }
    return scenarios;
}

function resolveOptions(scenario) {
    const options = { ...scenario.options };
    if (options.reduction != null) {
        const reduction = options.reduction;
        delete options.reduction;
        const textBudget = require('../../src/js/textBudget');
        const base = textBudget.estimateAgentMessages(scenario.messages);
        options.contextWindowTokens = Math.max(1, base - reduction + 1);
    }
    return options;
}

module.exports = { buildFitBudgetScenarios, resolveOptions };
