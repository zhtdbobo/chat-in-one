// Agent M4 long-task stress (lightweight): 50-step loop, several big tool
// outputs and a 100,000-character streamed final answer; all traffic stays
// on loopback. Run by `npm run test:stress` after long-text-stress.cjs.
const { app } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const repo = path.resolve(__dirname, '../..');
const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-agent-stress-'));
app.setPath('userData', path.join(baseDir, 'userData'));
process.env.CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR = path.join(baseDir, 'default-workspace');
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
process.env.CHAT_IN_ONE_AGENT_RUNS_DIR = path.join(baseDir, 'agent-runs');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

app.whenReady().then(async () => {
    let server;
    try {
        const { initStore, getStore } = require('../../src/js/main/store');
        const { handleAgentRequest } = require('../../src/js/main/agent/loop');
        const store = await initStore();
        const workspace = path.join(baseDir, 'workspace');
        fs.mkdirSync(workspace, { recursive: true });
        fs.writeFileSync(path.join(workspace, 'tiny.txt'), 'TINY');
        fs.writeFileSync(path.join(workspace, 'big.txt'),
            Array.from({ length: 2200 }, (_, i) => 'B' + i + '-' + 'x'.repeat(420)).join('\n'));
        store.set('agentWorkspaces', [{ id: 'ws-agent-stress', name: 'ws-agent-stress', path: fs.realpathSync(workspace), addedAt: 1 }]);

        const bodies = [];
        let step = 0;
        server = http.createServer(async (req, res) => {
            try {
                const chunks = [];
                for await (const chunk of req) chunks.push(chunk);
                const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
                bodies.push(body);
                const n = step++;
                if (n < 49) {
                    const big = n === 4 || n === 14 || n === 24;
                    const call = { id: 'stress_' + n, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: big ? 'big.txt' : 'tiny.txt' }) } };
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({
                        choices: [{ message: { role: 'assistant', content: null, tool_calls: [call] }, finish_reason: 'tool_calls' }],
                        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, model: 'agent-stress-model'
                    }));
                    return;
                }
                const finalText = 'S'.repeat(100000) + 'STRESS-END';
                res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
                for (let offset = 0; offset < finalText.length; offset += 4096) {
                    res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: finalText.slice(offset, offset + 4096) } }] }) + '\n\n');
                    if (offset % 16384 === 0) await delay(0);
                }
                res.write('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 100, total_tokens: 105 } }) + '\n\n');
                res.write('data: [DONE]\n\n');
                res.end();
            } catch (error) {
                if (!res.headersSent) res.writeHead(500);
                try { res.end(String(error && error.stack || error)); } catch (_) {}
            }
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1';
        const settings = JSON.parse(JSON.stringify(store.get('settings') || {}));
        settings.providers = [{ id: 'agent-stress-provider', name: 'Agent Stress', endpoint, apiKey: 'local-agent-stress-key', models: 'agent-stress-model', visibleModels: 'agent-stress-model', allModels: JSON.stringify([{ id: 'agent-stress-model', context_length: 8192 }]) }];
        settings.skills = []; settings.mcpServers = []; settings.enableThinking = false;
        settings.agent = { ...(settings.agent || {}), maxSteps: 50 };
        store.set('settings', settings);

        let beats = 0, maxGap = 0, last = performance.now();
        const beat = setInterval(() => { beats++; const now = performance.now(); maxGap = Math.max(maxGap, now - last); last = now; }, 20);
        const events = [];
        let settle;
        const terminal = new Promise(resolve => { settle = resolve; });
        let settled = false;
        const event = { reply: (channel, data) => {
            events.push({ channel, data });
            if (!settled && (channel === 'stream-end' || channel === 'stream-error') && data && data.requestId === 'req-agent-stress') {
                settled = true; settle({ channel, data });
            }
        } };
        const started = Date.now();
        await handleAgentRequest(event, {
            requestId: 'req-agent-stress', chatId: 'chat-agent-stress', providerId: 'agent-stress-provider',
            modelName: 'agent-stress-model', endpoint, systemPrompt: 'agent stress',
            messages: [{ role: 'user', content: '[[agent-stress]] 50 步长任务' }],
            enableThinking: false, mcpServerIds: [], mode: 'agent', workspaceId: 'ws-agent-stress',
            agent: { maxSteps: 50 }, modelCapabilities: { tools: true }, contextWindowTokens: 8192, agentRunRefs: []
        });
        const done = await terminal;
        const elapsed = Date.now() - started;
        clearInterval(beat);
        assert.equal(done.channel, 'stream-end');
        assert.equal(done.data.agentStatus, 'completed');
        assert.equal(done.data.finalText.length, 100010);
        assert.ok(done.data.finalText.endsWith('STRESS-END'));
        assert.equal(bodies.length, 50);
        assert.equal((done.data.steps || []).length, 50);
        assert.ok(Buffer.byteLength(JSON.stringify(done.data.steps || []), 'utf8') <= 64 * 1024);
        assert.ok(Array.isArray(bodies[0].tools) && bodies[0].tools.length > 0);
        assert.ok(elapsed < 100000, 'agent stress elapsed ' + elapsed);
        assert.ok(maxGap < 2000, 'event loop gap ' + maxGap);
        const runFile = path.join(process.env.CHAT_IN_ONE_AGENT_RUNS_DIR, done.data.agentRunId + '.jsonl');
        const runText = fs.readFileSync(runFile, 'utf8');
        assert.ok(runText.length > 100000 && runText.length < 30 * 1024 * 1024, 'run file size ' + runText.length);
        const heapMb = Math.round(process.memoryUsage().heapUsed / 1024 / 1024);
        console.log(JSON.stringify({
            phase: 'agent-stress', passed: 1, steps: 50, requests: bodies.length,
            finalChars: done.data.finalText.length, summaryBytes: Buffer.byteLength(JSON.stringify(done.data.steps || []), 'utf8'),
            runFileChars: runText.length, elapsedMs: elapsed, beats, maxEventLoopGapMs: Math.round(maxGap), heapMb
        }));
        server.closeAllConnections?.(); server.close();
        try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
        app.exit(0);
    } catch (error) {
        console.error('Agent stress failed:', error && error.stack || error);
        try { server && server.closeAllConnections?.(); server && server.close(); } catch (_) {}
        app.exit(1);
    }
});
