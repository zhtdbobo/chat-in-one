// Temporary probe: computed styles / contrast / clipping checks for the v2.2 mockups.
const { app, BrowserWindow } = require('electron');
const path = require('node:path');

const htmlPath = path.join(__dirname, 'mockup.html');
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor', '1');

const SCENES = ['01', '02', '03', '04', '05', '06', '07', '08', '09'];

app.whenReady().then(async () => {
    const win = new BrowserWindow({
        width: 1280, height: 800, useContentSize: true, show: false, frame: false,
        webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    for (const id of SCENES) {
        await win.loadFile(htmlPath, { query: { scene: id } });
        await win.webContents.executeJavaScript('document.fonts.ready.then(() => true)');
        await new Promise(r => setTimeout(r, 120));
        const out = await win.webContents.executeJavaScript(`(() => {
            const root = document.querySelector('.mockup-scene');
            const cs = el => el ? getComputedStyle(el) : null;
            const report = { theme: document.body.className };
            const todo = root.querySelector('.agent-todo-panel');
            if (todo) {
                const s = cs(todo);
                report.todo = { borderTopWidth: s.borderTopWidth, borderTopStyle: s.borderTopStyle, borderTopColor: s.borderTopColor, bg: s.backgroundColor };
                const mark = root.querySelector('.agent-todo-item[data-status="in_progress"] .agent-todo-mark');
                if (mark) report.inProgressMark = cs(mark).color;
            }
            const reason = root.querySelector('.agent-approval-reason');
            if (reason) report.reasonColor = cs(reason).color;
            const chip = root.querySelector('.agent-approval-command-action');
            if (chip) report.chip = { border: cs(chip).borderTopStyle + ' ' + cs(chip).borderTopWidth + ' ' + cs(chip).borderTopColor, color: cs(chip).color };
            const ta = root.querySelector('.agent-approval-feedback-input');
            if (ta) report.textarea = { color: cs(ta).color, bg: cs(ta).backgroundColor, border: cs(ta).borderTopWidth + ' ' + cs(ta).borderTopStyle, font: cs(ta).fontSize };
            const sel = root.querySelector('#agent-permission-mode');
            if (sel) {
                const opts = Array.from(sel.options).map(o => ({ v: o.value, t: o.textContent, disabled: o.disabled }));
                report.select = { value: sel.value, color: cs(sel).color, bg: cs(sel).backgroundColor, opts };
            }
            const hint = root.querySelector('#agent-permission-hint');
            if (hint) report.hint = { text: hint.textContent, hidden: hint.hidden };
            const badge = root.querySelector('.agent-process-permission');
            if (badge) report.permBadge = { text: badge.textContent, hidden: badge.hidden, mode: badge.dataset.permissionMode };
            const backend = root.querySelector('#agent-backend-badge');
            if (backend) report.backendBadge = { text: backend.textContent, hidden: backend.hidden, backend: backend.dataset.backend };
            const extNote = root.querySelector('[data-field="externalNote"]');
            if (extNote) report.extNote = { color: cs(extNote).color, fontSize: cs(extNote).fontSize };
            const engine = root.querySelector('[data-field="engineBadge"]');
            if (engine) report.engineBadge = { border: cs(engine).borderTopStyle + ' ' + cs(engine).borderTopColor, color: cs(engine).color };
            const risk = root.querySelector('.agent-approval-risk-tags');
            report.riskTags = !!risk;
            const overflowText = [];
            for (const el of root.querySelectorAll('.agent-todo-text, .agent-approval-summary, .agent-approval-reason, .agent-approval-consent-note, .agent-notice, .agent-tool-target, .agent-permission-hint')) {
                if (!el.getClientRects().length) continue;
                if (el.scrollWidth > el.clientWidth + 1) overflowText.push((el.className.split(' ')[0]) + ':' + el.scrollWidth + '>' + el.clientWidth);
            }
            report.textOverflow = overflowText;
            return report;
        })()`);
        console.log('SCENE ' + id + ' ' + JSON.stringify(out));
    }
    win.destroy();
    app.exit(0);
});
