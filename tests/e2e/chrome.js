// node tests/e2e/chrome.js — loads dist/chrome into headless Chromium and drives it over the DevTools pipe.
// PASSPORT_CHROMIUM selects the executable (default: chromium).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { ROOT, sleep, buildExtension, startSite, runScenarios } = require('./common');

async function main() {
    buildExtension();
    const site = await startSite();
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'passport-e2e-chrome-'));
    const child = spawn(process.env.PASSPORT_CHROMIUM || 'chromium', [
        '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--user-data-dir=' + profile,
        '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
        '--host-resolver-rules=MAP * 127.0.0.1', '--ignore-certificate-errors', '--window-size=1300,1000', 'about:blank'
    ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    let failed = 1;
    try {
        let sequence = 0;
        let buffered = '';
        const pending = new Map();
        child.stdio[4].on('data', chunk => {
            buffered += chunk;
            for (let end; (end = buffered.indexOf('\0')) >= 0; buffered = buffered.slice(end + 1)) {
                const message = JSON.parse(buffered.slice(0, end));
                const waiting = pending.get(message.id);
                if (!waiting) continue;
                pending.delete(message.id);
                if (message.error) waiting.reject(new Error(message.error.message));
                else waiting.resolve(message.result);
            }
        });
        const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
            const id = ++sequence;
            pending.set(id, { resolve, reject });
            child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
        });
        const openTab = async url => {
            const { targetId } = await send('Target.createTarget', { url });
            const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
            await send('Runtime.enable', {}, sessionId);
            return sessionId;
        };
        const evaluate = async (sessionId, expression) => {
            const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
            if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
            return result.result.value;
        };
        const workers = async id => (await send('Target.getTargets')).targetInfos
            .filter(target => target.type === 'service_worker' && target.url.startsWith('chrome-extension://' + id + '/'));

        const { id } = await send('Extensions.loadUnpacked', { path: path.join(ROOT, 'dist', 'chrome') });
        await sleep(1500);
        const page = await openTab(site.origin + '/bron');
        let popup;
        failed = await runScenarios({
            name: 'Chromium',
            evaluate: expression => evaluate(page, expression),
            async stopBackground() {
                const running = await workers(id);
                for (const worker of running) await send('Target.closeTarget', { targetId: worker.targetId });
                await sleep(300);
                return running.length > 0 && (await workers(id)).length === 0;
            },
            popup: {
                async open() { popup = await openTab('chrome-extension://' + id + '/popup.html'); await sleep(1500); },
                evaluate: expression => evaluate(popup, expression)
            }
        }, site);
    } catch (error) {
        console.log('FAIL - ' + (error && error.stack || error));
    } finally {
        child.kill();
        site.close();
        await sleep(500);
        fs.rmSync(profile, { recursive: true, force: true });
    }
    process.exitCode = failed ? 1 : 0;
}

main();
