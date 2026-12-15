// Agent event emitter: assigns a monotonically increasing `seq` and `ts` to
// every event and batches text deltas so text chunks and lifecycle events stay
// in order. All events travel through the same reply closure as normal chat,
// which keeps Electron IPC ordering.

function createAgentEmitter(reply, base = {}) {
    let seq = 0;
    let step = 1;
    let timer = null;
    let firstTokenLatency;
    let pendingContent = [];
    let pendingReasoning = [];
    let pendingLength = 0;

    function send(channel, data = {}) {
        const envelope = { ...base, ...data, seq: ++seq, ts: Date.now() };
        // Text/lifecycle streams keep their existing IPC channel; Agent
        // lifecycle events all travel on the single "agent-event" channel with
        // a `type` field so the preload listener stays a single subscription.
        if (channel.startsWith('agent-')) reply('agent-event', { type: channel, ...envelope });
        else reply(channel, envelope);
        return envelope;
    }

    function flush() {
        if (timer) { clearTimeout(timer); timer = null; }
        if (!pendingLength) return;
        const payload = {
            ...(pendingContent.length ? { content: pendingContent.join('') } : {}),
            ...(pendingReasoning.length ? { reasoning_content: pendingReasoning.join('') } : {}),
            firstTokenLatency,
            step
        };
        pendingContent = [];
        pendingReasoning = [];
        pendingLength = 0;
        send('stream-chunk', payload);
    }

    // Compatible with modelTransport.consumeResponse's text emitter callback.
    function emitText(channel, data = {}) {
        if (channel !== 'stream-chunk' || data.tool_call || (!data.content && !data.reasoning_content)) {
            flush();
            send(channel, { ...data, step: data.step ?? step });
            return;
        }
        if (data.content) { pendingContent.push(data.content); pendingLength += data.content.length; }
        if (data.reasoning_content) { pendingReasoning.push(data.reasoning_content); pendingLength += data.reasoning_content.length; }
        firstTokenLatency ??= data.firstTokenLatency;
        if (pendingLength >= 4096) flush();
        else if (!timer) timer = setTimeout(flush, 32);
    }

    // Lifecycle events flush pending text first so text is never reordered
    // after the event that logically follows it.
    function emit(channel, data = {}) {
        flush();
        return send(channel, data);
    }

    function setStep(next) {
        if (Number.isInteger(next) && next > 0) step = next;
    }

    return {
        emit,
        emitText,
        flush,
        send,
        setStep,
        getStep: () => step,
        getSeq: () => seq
    };
}

module.exports = { createAgentEmitter };
