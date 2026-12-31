// Session ID cross-chat reference resolution & non-mutating history attachment.
'use strict';

const { extractReferencedChats, attachSessionReferencesToHistory } = require('../../src/js/main/agent/sessionRefs');

const ID_A = '73ec4f70-77f0-412e-9768-4c480c34c211';
const ID_B = '11111111-2222-3333-4444-555555555555';
const CHATS = [
    { id: ID_A, title: '贪吃蛇开发', messages: [
        { role: 'user', content: '记住暗号蓝色考拉927，帮我写贪吃蛇' },
        { role: 'assistant', content: { content: '好的，已记住暗号：蓝色考拉927，贪吃蛇写好了。' } }
    ] },
    { id: ID_B, title: '另一个对话', messages: [{ role: 'user', content: 'hi' }] }
];

describe('sessionRefs', () => {
    test('matches only existing local chat Session IDs and skips currentChatId and unknown UUIDs', () => {
        const text = '参考 Session ID: ' + ID_A + ' 还有 ' + ID_B + ' 和随机 UUID 99999999-8888-7777-6666-555555555555';
        const m = extractReferencedChats(text, CHATS, ID_B);
        expect(m.map(c => c.id)).toEqual([ID_A]); // ID_B is current -> excluded; unknown UUID not matched
    });

    test('supports uppercase UUID mention matching lowercase chat.id and case-insensitive label', () => {
        const m = extractReferencedChats('看看这个 ' + ID_A.toUpperCase(), CHATS, 'other');
        expect(m.map(c => c.id)).toEqual([ID_A]);
    });

    test('attaches referenced chat content to last user message without mutating original history or stored strings', () => {
        const originalHistory = [
            { role: 'user', content: '之前的问题' },
            { role: 'assistant', content: '之前的回答' },
            { role: 'user', content: '这个会话 ' + ID_A + ' 里暗号是什么？' }
        ];
        const snapshot = JSON.parse(JSON.stringify(originalHistory));
        const res = attachSessionReferencesToHistory(originalHistory, originalHistory[2].content, {
            chats: CHATS, currentChatId: ID_B
        });
        expect(res.referencedIds).toEqual([ID_A]);
        expect(originalHistory).toEqual(snapshot); // unmodified
        expect(res.history[0].content).toBe('之前的问题');
        const last = res.history[2].content;
        expect(last).toContain('这个会话 ' + ID_A + ' 里暗号是什么？');
        expect(last).toContain('蓝色考拉927');
        expect(last).toContain('贪吃蛇开发');
        expect(last).toContain('本机数据'); // tells model it's local data, no web search needed
    });

    test('long referenced chat truncates middle preserving head and latest tail; no match returns history untouched', () => {
        const longChat = {
            id: ID_A, title: '长会话',
            messages: Array.from({ length: 200 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: '第' + i + '条' + '字'.repeat(100) }))
        };
        const h = [{ role: 'user', content: '看看 ' + ID_A }];
        const r = attachSessionReferencesToHistory(h, h[0].content, { chats: [longChat], currentChatId: 'cur', perChatBudget: 4000 });
        expect(r.history[0].content.length).toBeLessThan(5500);
        expect(r.history[0].content).toContain('中间部分因长度限制省略');

        const untouched = attachSessionReferencesToHistory(h, '普通问题没有ID', { chats: CHATS, currentChatId: 'cur' });
        expect(untouched.history).toBe(h); // exact same reference returned when no match
        expect(untouched.referencedIds).toEqual([]);
    });
});
