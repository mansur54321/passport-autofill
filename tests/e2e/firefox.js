// node tests/e2e/firefox.js — installs dist/firefox into headless Firefox and drives it over WebDriver BiDi.
// PASSPORT_FIREFOX selects the executable (default: firefox).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { ROOT, HOST, sleep, buildExtension, startSite, runScenarios } = require('./common');

const ADDON_ID = 'passport-autofill@fstravel.asia';
const ADDON_UUID = '0f0e0d0c-0b0a-4908-8706-050403020100'; // pinned so the popup address is known

async function main() {
    buildExtension();
    const site = await startSite();
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'passport-e2e-firefox-'));
    // Only the stand-in host resolves (to 127.0.0.1); everything else goes to a proxy that does not exist.
    fs.writeFileSync(path.join(profile, 'user.js'), [
        ['network.dns.localDomains', HOST], ['network.proxy.type', 1],
        ['network.proxy.http', '127.0.0.1'], ['network.proxy.http_port', 9], ['network.proxy.ssl', '127.0.0.1'], ['network.proxy.ssl_port', 9],
        ['network.proxy.no_proxies_on', HOST + ', localhost, 127.0.0.1'],
        ['extensions.webextensions.uuids', JSON.stringify({ [ADDON_ID]: ADDON_UUID })],
        ['app.update.enabled', false], ['extensions.update.enabled', false], ['browser.shell.checkDefaultBrowser', false],
        ['datareporting.policy.dataSubmissionEnabled', false], ['toolkit.telemetry.enabled', false], ['browser.aboutwelcome.enabled', false]
    ].map(([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});`).join('\n'));
    const child = spawn(process.env.PASSPORT_FIREFOX || 'firefox', ['--headless', '--no-remote', '--profile', profile, '--remote-debugging-port', '0'], {
        stdio: ['ignore', 'ignore', 'pipe'],
        env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } // lets the test open the extension's own popup page
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    let failed = 1;
    try {
        let address;
        for (let attempt = 0; attempt < 300 && !address; attempt++) {
            await sleep(100);
            address = stderr.match(/WebDriver BiDi listening on (ws:\/\/\S+)/);
        }
        if (!address) throw new Error('Firefox did not start: ' + stderr.slice(0, 500));
        const socket = new WebSocket(address[1] + '/session');
        await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('BiDi connection failed')); });
        let sequence = 0;
        const pending = new Map();
        socket.onmessage = event => {
            const message = JSON.parse(event.data);
            const waiting = pending.get(message.id);
            if (!waiting) return;
            pending.delete(message.id);
            if (message.type === 'error') waiting.reject(new Error(message.error + ': ' + message.message));
            else waiting.resolve(message.result);
        };
        const send = (method, params = {}) => new Promise((resolve, reject) => {
            const id = ++sequence;
            pending.set(id, { resolve, reject });
            socket.send(JSON.stringify({ id, method, params }));
        });
        const evaluate = async (context, expression) => {
            const result = await send('script.evaluate', { expression, target: { context }, awaitPromise: true, resultOwnership: 'none' });
            if (result.type === 'exception') throw new Error(result.exceptionDetails.text);
            return result.result.value;
        };

        await send('session.new', { capabilities: { alwaysMatch: { acceptInsecureCerts: true } } });
        await send('webExtension.install', { extensionData: { type: 'path', path: path.join(ROOT, 'dist', 'firefox') } });
        await sleep(1500);
        const page = (await send('browsingContext.getTree')).contexts[0].context;
        await send('browsingContext.navigate', { context: page, url: site.origin + '/bron', wait: 'complete' });
        let popup;
        failed = await runScenarios({
            name: 'Firefox',
            evaluate: expression => evaluate(page, expression),
            popup: {
                async open() {
                    popup = (await send('browsingContext.create', { type: 'tab' })).context;
                    await send('browsingContext.navigate', { context: popup, url: 'moz-extension://' + ADDON_UUID + '/popup.html', wait: 'complete' });
                    await sleep(1500);
                },
                evaluate: expression => evaluate(popup, expression)
            }
        }, site);
    } catch (error) {
        console.log('FAIL - ' + (error && error.stack || error));
    } finally {
        child.kill();
        site.close();
        await sleep(1500);
        fs.rmSync(profile, { recursive: true, force: true });
    }
    process.exitCode = failed ? 1 : 0;
}

main();
