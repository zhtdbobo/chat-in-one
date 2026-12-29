'use strict';

const { iconForLocalItem } = require('../../src/js/localPathChips');

describe('composer local path chip icon mapper', () => {
    test('directory paths resolve to folder icon', () => {
        expect(iconForLocalItem({ isDirectory: true }).icon).toBe('ph-folder');
    });
    test('image extensions resolve to image icon', () => {
        expect(iconForLocalItem({ ext: '.PNG' }).icon).toBe('ph-image');
        expect(iconForLocalItem({ ext: '.jpg' }).icon).toBe('ph-image');
    });
    test('pdf / code / archive / text / fallback icons map correctly', () => {
        expect(iconForLocalItem({ ext: '.pdf' }).icon).toBe('ph-file-pdf');
        expect(iconForLocalItem({ ext: '.py' }).icon).toBe('ph-file-code');
        expect(iconForLocalItem({ ext: '.ts' }).icon).toBe('ph-file-code');
        expect(iconForLocalItem({ ext: '.zip' }).icon).toBe('ph-file-zip');
        expect(iconForLocalItem({ ext: '.txt' }).icon).toBe('ph-file-text');
        expect(iconForLocalItem({ ext: '.bin' }).icon).toBe('ph-file');
        expect(iconForLocalItem({ name: 'report.pdf' }).icon).toBe('ph-file-pdf');
    });
});
