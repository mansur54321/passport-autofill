// Chrome only. Pages cannot start extension workers and the service worker has no DOM,
// so pdf.js and Tesseract run here. The page talks to this document directly: a long OCR
// then does not depend on the service worker staying awake.
(function() {
    'use strict';

    const IDLE_MS = 60000;
    let active = 0;
    let closeTimer = null;

    function scheduleClose() {
        clearTimeout(closeTimer);
        if (!active) closeTimer = setTimeout(function() { window.close(); }, IDLE_MS);
    }

    chrome.runtime.onMessage.addListener(function(message, sender, sendResponse) {
        if (!message || message.target !== 'offscreen') return false;
        if (message.action === 'ping') {
            scheduleClose();
            sendResponse({ ready: true });
            return false;
        }
        if (message.action !== 'parseDocument') return false;
        active++;
        clearTimeout(closeTimer);
        DocumentReader.readEncoded(message, { pdfjs: pdfjsLib })
            .then(sendResponse, function(error) { sendResponse({ error: error && error.message || 'Document error' }); })
            .finally(function() { active--; scheduleClose(); });
        return true;
    });

    scheduleClose();
})();
