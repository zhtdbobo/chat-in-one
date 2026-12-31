// Unit tests for uiHints positioning math + index.html static tooltip wiring.
'use strict';

const fs = require('fs');
const path = require('path');
const { computeTooltipPosition } = require('../../src/js/uiHints');

describe('uiHints computeTooltipPosition', () => {
    test('places bubble below trigger centered horizontally', () => {
        const pos = computeTooltipPosition(
            { left: 300, width: 16, top: 50, bottom: 66 },
            { width: 300, height: 120 },
            { width: 1280, height: 800 }
        );
        expect(pos.left).toBe(308 - 150); // 158, centered on icon center 308
        expect(pos.top).toBe(74); // bottom 66 + gap 8
    });

    test('clamps left edge to viewport margin', () => {
        const pos = computeTooltipPosition(
            { left: 20, width: 16, top: 100, bottom: 116 },
            { width: 300, height: 100 },
            { width: 1280, height: 800 }
        );
        expect(pos.left).toBe(10);
        expect(pos.top).toBe(124);
    });

    test('clamps right edge so wide tooltip stays inside viewport', () => {
        const pos = computeTooltipPosition(
            { left: 1240, width: 16, top: 100, bottom: 116 },
            { width: 360, height: 100 },
            { width: 1280, height: 800 }
        );
        expect(pos.left + 360).toBeLessThanOrEqual(1270);
        expect(pos.left).toBeGreaterThanOrEqual(10);
    });

    test('flips above trigger when bottom space is insufficient', () => {
        const pos = computeTooltipPosition(
            { left: 500, width: 16, top: 720, bottom: 736 },
            { width: 320, height: 140 },
            { width: 1280, height: 800 }
        );
        expect(pos.top).toBe(720 - 140 - 8);
    });

    test('narrow tiny viewport still clamps into visible area', () => {
        const pos = computeTooltipPosition(
            { left: 5, width: 10, top: 2, bottom: 12 },
            { width: 200, height: 90 },
            { width: 220, height: 110 }
        );
        expect(pos.left).toBeGreaterThanOrEqual(10);
        expect(pos.left + 200).toBeLessThanOrEqual(210);
        expect(pos.top).toBeGreaterThanOrEqual(10);
    });
});

describe('index.html concise hints wiring', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');

    test('loads uiHints.js and ui-hints.css and keeps hidden test-referenced sources intact', () => {
        expect(html).toContain('src="src/js/uiHints.js"');
        const cssIndex = fs.readFileSync(path.join(__dirname, '../../src/assets/css/index.css'), 'utf8');
        expect(cssIndex).toContain("@import 'ui-hints.css';");
        expect(html).toContain('id="agent-subagents-hint" class="agent-subagents-hint" hidden');
        expect(html).toContain('aria-describedby="agent-subagents-hint"');
        expect(html).toContain('id="agent-subagents-token-note" class="agent-subagents-hint" hidden');
        expect(html).toContain('id="skills-roots" class="skills-roots" hidden');
    });

    test('every data-hint-source reference resolves to an existing id in index.html', () => {
        const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
        const refs = [...html.matchAll(/data-hint-source="([^"]+)"/g)].map(m => m[1]);
        expect(refs.length).toBeGreaterThanOrEqual(10);
        for (const group of refs) {
            for (const id of group.split(',').map(s => s.trim()).filter(Boolean)) {
                expect(ids.has(id)).toBe(true);
            }
        }
    });
});
