// Shared token estimator (UMD): loaded by the renderer and required by the main
// process so context budget warnings/trimming use the same numbers. The renderer
// `utils.js` keeps same-named globals that delegate here when this file is loaded.
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else Object.assign(root, { TextBudget: api });
})(globalThis, function () {
    function getModelContextWindowTokens(modelName) {
        const id = String(modelName || '').toLowerCase();
        if (!id) return 131072;

        // 1. Prefer explicit "###k" patterns in model name (e.g. gpt-4-32k, moonshot-v1-128k)
        const kMatch = id.match(/(?:^|[^0-9])(\d{1,3})k(?:[^0-9]|$)/i);
        if (kMatch) {
            const k = parseInt(kMatch[1], 10);
            if (Number.isFinite(k) && k > 0) return k * 1000;
        }

        // 2. Exact "1m" or "1m+" suffix pattern (e.g. gpt-4.1, gemini-2.5-pro-001)
        if (/\b1m(?!\d)/.test(id)) return 1000000;

        // 3. Claude Series (Anthropic) — all Claude 3+ models support 200K
        if (/claude-(3|4|5)/.test(id)) return 200000;
        if (id.includes('claude-2') || id.includes('claude-instant')) return 100000;

        // 4. Gemini Series (Google)
        if (id.includes('gemini-3') || id.includes('gemini-2.5')) return 1048576;
        if (id.includes('gemini-1.5-pro')) return 2097152;
        if (id.includes('gemini-1.5-flash')) return 1048576;
        if (id.includes('gemini-2.0-pro') || id.includes('gemini-2-pro') || id.includes('gemini-2-ultra')) return 2097152;
        if (id.includes('gemini-2.')) return 1048576;
        if (id.includes('gemini-2-flash')) return 1048576;
        if (id.includes('gemini-pro') || id.includes('gemini-1.0-pro') || id.includes('gemini-ultra')) return 32768;
        if (id.includes('gemini-vision')) return 32768;

        // 5. GPT Series (OpenAI) — order matters: check specific before generic
        if (id.includes('gpt-5') || id.includes('gpt_5')) return 128000;
        if (id.includes('gpt-4.1') || id.includes('gpt-4_1')) return 1000000;
        if (id.includes('gpt-4-vision') || id.includes('gpt-4-turbo')) return 128000;
        if (id.includes('gpt-4o')) return 128000;
        if (id.includes('gpt-4-32k')) return 32768;
        if (id.includes('gpt-4')) return 8192;
        if (id.includes('gpt-3.5-turbo-16k')) return 16385;
        if (id.includes('gpt-3.5')) return 4096;

        // 6. O Series (OpenAI reasoning)
        if (/\bo[1-9]/.test(id)) {
            if (id.includes('mini') || id.includes('preview')) return 128000;
            return 200000;
        }

        // 7. DeepSeek Series
        if (id.includes('deepseek-v3')) return 1000000;
        if (id.includes('deepseek-r1')) return 128000;
        if (id.includes('deepseek-chat') || id.includes('deepseek-coder')) return 128000;
        if (id.includes('deepseek-vl2')) return 131072;
        if (id.includes('deepseek-vl')) return 4096;
        if (id.includes('deepseek-math')) return 4096;

        // 8. Qwen Series (Aliyun)
        if (/qwen[-.]?3\.5/.test(id)) return 131072;
        if (/\bqwen[-.]?3\b/.test(id) || /\bqwen3\b/.test(id)) return 131072;
        if (/qwq/.test(id)) return 131072;
        if (id.includes('qwen2.5')) return 131072;
        if (id.includes('qwen-vl') || id.includes('qwen2-vl') || id.includes('qwen2.5-vl')) return 131072;
        if (id.includes('qwen2-')) return 32768;
        if (id.includes('qwen') && (id.includes('plus') || id.includes('max') || id.includes('long-context'))) return 131072;
        if (id.includes('qwen-turbo')) return 32768;

        // 9. Kimi / Moonshot Series
        if (id.includes('kimi-k')) return 128000;
        if (id.includes('moonshot')) return 128000;

        // 10. Grok Series (xAI)
        if (id.includes('grok-4') || id.includes('grok-3')) return 131072;
        if (id.includes('grok-2')) return 131072;

        // 11. Llama Series (Meta)
        if (/llama[-.]?3\.(1|2)/.test(id)) return 131072;
        if (/llama[-.]?3\b/.test(id)) return 8192;
        if (/llama[-.]?2/.test(id)) return 4096;

        // 12. Mistral Series
        if (/mistral-large/.test(id)) return 131072;
        if (/mistral-medium/.test(id)) return 32768;
        if (/mistral-small/.test(id)) return 32768;
        if (/mixtral/.test(id)) return 32768;
        if (id.includes('codestral')) return 32768;

        // 13. Ernie Series (Baidu)
        if (/ernie[-.]?4\.5/.test(id)) return 131072;
        if (/ernie[-.]?4/.test(id)) return 131072;
        if (/ernie[-.]?3\.5/.test(id)) return 32768;
        if (/ernie[-.]?3/.test(id)) return 32768;
        if (id.includes('ernie-pro') || id.includes('ernie-lite') || id.includes('ernie-speed') || id.includes('ernie-text')) return 8192;

        // 14. Hunyuan Series (Tencent)
        if (/hunyuan[-.]?2/.test(id)) return 131072;
        if (/hunyuan/.test(id)) return 32768;

        // 15. Yi Series (01.AI)
        if (id.includes('yi-large') || id.includes('yi-vision') || id.includes('yi-lightning')) return 131072;
        if (id.includes('yi-medium') || id.includes('yi-spark')) return 16384;

        // 16. Doubao Series (ByteDance)
        if (id.includes('doubao')) return 131072;

        // 17. MiniMax Series
        if (id.includes('minimax-01') || id.includes('minimax-vl-01') || id.includes('minimax-text-01')) return 1048576;
        if (id.includes('minimax')) return 131072;

        // 18. Cohere Command-R Series
        if (id.includes('command-r') || id.includes('command-a') || id.includes('command-nightly')) return 131072;

        // 19. Perplexity Sonar Series
        if (id.includes('sonar')) return 131072;

        // 20. 360GPT Series
        if (id.includes('360gpt')) return 131072;

        // 21. StepFun Series
        if (id.includes('step-1v') || id.includes('step-2')) return 131072;

        // 22. Baichuan Series
        if (id.includes('baichuan-3') || id.includes('baichuan-4')) return 131072;

        // 23. InternLM Series
        if (id.includes('internlm2.5') || id.includes('internlm-xcomposer2')) return 32768;

        // 24. Fireworks / Function-calling models
        if (id.includes('firefunction')) return 32768;

        // 25. Open-source legacy models (low context)
        if (id.includes('llava') || id.includes('cogvlm')) return 4096;
        if (id.includes('falcon')) return 2048;
        if (id.includes('vicuna') || id.includes('alpaca')) return 2048;
        if (id.includes('mpt-30b') || id.includes('mpt-7b')) return 8192;
        if (id.includes('starling')) return 8192;

        // 26. Common context hints
        if (id.includes('128k')) return 131072;
        if (id.includes('200k')) return 200000;
        if (id.includes('1m')) return 1000000;
        if (id.includes('32k')) return 32768;
        if (id.includes('16k')) return 16384;
        if (id.includes('8k')) return 8192;
        if (id.includes('4k')) return 4096;

        return 131072;
    }

    function estimateTokensFromText(text) {
        const s = String(text ?? '');
        if (!s) return 0;

        // Heuristic: CJK chars ~1 token/char, non-CJK ~1 token/4 chars.
        let cjk = 0;
        for (let index = 0; index < s.length; index++) {
            const code = s.charCodeAt(index);
            if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf) ||
                (code >= 0x3040 && code <= 0x30ff) || (code >= 0xac00 && code <= 0xd7af)) cjk++;
        }
        const nonCjkChars = Math.max(0, s.length - cjk);
        return Math.ceil(cjk * 1.0 + nonCjkChars / 4);
    }

    function estimateTokensFromMessageContent(content) {
        if (content == null) return 0;

        if (Array.isArray(content)) {
            let sum = 0;
            for (const item of content) {
                if (!item) continue;
                const t = String(item.type || '').toLowerCase();
                if (t === 'text') {
                    sum += estimateTokensFromText(item.text || '');
                } else if (t === 'file') {
                    sum += 1000;
                } else if (t === 'image' || t === 'image_url') {
                    sum += 1000;
                } else {
                    sum += estimateTokensFromText(JSON.stringify(item));
                }
            }
            return sum;
        }

        if (typeof content === 'string') return estimateTokensFromText(content);

        if (typeof content === 'object') {
            let sum = 0;
            if (content.content != null) sum += estimateTokensFromText(content.content);
            if (content.reasoning_content != null) sum += estimateTokensFromText(content.reasoning_content);
            if (Array.isArray(content.attachments)) {
                const imgCount = content.attachments.filter(a => String(a?.type || '').startsWith('image/')).length;
                sum += imgCount * 1000;
            }
            const keys = Object.keys(content);
            if (keys.length > 3) sum += Math.min(200, keys.length * 10);
            return sum;
        }

        return estimateTokensFromText(String(content));
    }

    function estimateTokensFromMessages(messages) {
        if (!Array.isArray(messages)) return 0;
        let sum = 0;
        for (const msg of messages) {
            if (!msg) continue;
            sum += 4;
            sum += estimateTokensFromMessageContent(msg.content);
        }
        return sum;
    }

    // Same signature/defaults as the renderer's historical estimateConversationTokens
    // (default output reserve 2048) so ordinary-chat estimates do not drift.
    function estimateConversationTokens({ systemPrompt, messages, maxOutputTokens, modelName, contextLimitTokens }) {
        const contextLimit = (contextLimitTokens && Number.isFinite(contextLimitTokens) && contextLimitTokens > 0)
            ? contextLimitTokens
            : getModelContextWindowTokens(modelName);
        const promptTokens = estimateTokensFromText(systemPrompt || '');
        const msgTokens = estimateTokensFromMessages(messages || []);
        const outputReserve = (maxOutputTokens && maxOutputTokens > 0) ? maxOutputTokens : 2048;
        const estimatedInput = promptTokens + msgTokens;
        const estimatedTotal = estimatedInput + outputReserve;
        return { contextLimit, promptTokens, msgTokens, estimatedInput, estimatedTotal, outputReserve };
    }

    // Agent transcripts include tool_calls arguments, tool_call ids and tool
    // messages; count those explicitly instead of only msg.content.
    function estimateAgentMessages(messages) {
        if (!Array.isArray(messages)) return 0;
        let sum = 0;
        for (const message of messages) {
            if (!message || typeof message !== 'object') continue;
            sum += 4;
            sum += estimateTokensFromMessageContent(message.content);
            if (Array.isArray(message.tool_calls)) {
                for (const call of message.tool_calls) {
                    if (!call) continue;
                    const fn = call.function || {};
                    sum += 3 + estimateTokensFromText(String(call.id || '')) +
                        estimateTokensFromText(String(fn.name || '')) +
                        estimateTokensFromText(String(fn.arguments || ''));
                }
            }
            if (message.role === 'tool') {
                sum += 3 + estimateTokensFromText(String(message.tool_call_id || ''));
            }
        }
        return sum;
    }

    function estimateToolSchemas(tools) {
        if (!Array.isArray(tools) || !tools.length) return 0;
        try { return estimateTokensFromText(JSON.stringify(tools)); }
        catch (_) { return 0; }
    }

    return {
        getModelContextWindowTokens,
        estimateTokensFromText,
        estimateTokensFromMessageContent,
        estimateTokensFromMessages,
        estimateConversationTokens,
        estimateAgentMessages,
        estimateToolSchemas
    };
});
