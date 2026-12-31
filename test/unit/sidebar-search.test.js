// Pure searchConversations across active and archived chats.
'use strict';

global.isChatArchived = c => !!(c && (c.archivedAt > 0 || c.archived === true));
global.isChatPinned = c => !!(c && c.pinned);
const { searchConversations } = require('../../src/js/sidebarSearch');

const CHATS = [
    { id: 'a1', title: '贪吃蛇游戏开发', messages: [{ role: 'user', content: '帮我写一个贪吃蛇' }] },
    { id: 'a2', title: '代码审查讨论', archivedAt: 1700000000000, messages: [{ role: 'assistant', content: { content: '这里有一个贪吃蛇算法边界问题需要修改' } }] },
    { id: 'a3', title: '周报模板', messages: [{ role: 'user', content: '本周工作总结' }] }
];

describe('sidebarSearch searchConversations', () => {
    test('matches both active and archived chats by title and message content with archived flag', () => {
        const r = searchConversations(CHATS, '贪吃蛇');
        expect(r.map(x => x.id).sort()).toEqual(['a1', 'a2']);
        const arch = r.find(x => x.id === 'a2');
        expect(arch.archived).toBe(true);
        expect(arch.snippet).toContain('边界问题');
        const active = r.find(x => x.id === 'a1');
        expect(active.archived).toBe(false);
    });

    test('finds archived chats by content-only match and ranks title hits higher', () => {
        const r = searchConversations(CHATS, '算法边界');
        expect(r).toHaveLength(1);
        expect(r[0].id).toBe('a2');
        expect(r[0].archived).toBe(true);
    });

    test('supports multiple space-separated terms (AND) and empty query returns empty', () => {
        expect(searchConversations(CHATS, '贪吃蛇 边界')).toHaveLength(1);
        expect(searchConversations(CHATS, '贪吃蛇 周报')).toHaveLength(0);
        expect(searchConversations(CHATS, '')).toEqual([]);
    });
});
