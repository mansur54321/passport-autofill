(function(root) {
    if (root.DocumentReader) return;
    const fields = ['surname', 'name', 'number', 'birthDate', 'issueDate', 'validDate', 'iin', 'gender', 'nationality', 'documentType', 'authority'];
    const candidate = data => !!data.documentType && !!(data.number || (data.iin && data.birthDate));
    const complete = data => candidate(data) && data.isValid && !!data.nationality;
    const score = data => fields.filter(key => data[key]).length + (data.number ? 5 : 0) + (data.isValid ? 20 : 0) + (candidate(data) ? 10 : 0);
    // Tesseract confidence of upright synthetic documents is 73-87, of rotated ones 29-58.
    const UPRIGHT_CONFIDENCE = 65;
    const supportingPage = text => /BANK STATEMENT|ACCOUNT TRANSACTIONS|TO WHOM IT MAY CONCERN|ВЫПИСКА|СПРАВКА|ОПРОСНЫЙ ЛИСТ/i.test(text) &&
        !/PASSPORT|УДОСТОВЕРЕНИЕ\s+ЛИЧНОСТИ|IDENTITY\s+CARD|P</i.test(text);

    function assertSingleDocument(text) {
        const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
        const numbers = new Set();
        for (let index = 0; index < lines.length; index++) {
            const parsed = root.PassportParser.parseMRZ(lines.slice(index, index + 3).join('\n'));
            if (parsed?.documentType && parsed.number) numbers.add(parsed.number);
        }
        if (numbers.size > 1) throw new Error('Multiple documents found on one page; split or crop each document before filling');
    }

    function readFile(file, method) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(new Error('Cannot read document file'));
            reader.onabort = () => reject(new Error('Document reading cancelled'));
            reader[method](file);
        });
    }

    function canvas(width, height) {
        width = Math.ceil(width);
        height = Math.ceil(height);
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || width * height > 25e6) {
            throw new Error('Document image is too large (25 megapixels max)');
        }
        const result = root.document ? root.document.createElement('canvas') : new root.OffscreenCanvas(width, height);
        result.width = width;
        result.height = height;
        return result;
    }

    function rotate(source, angle) {
        if (!angle) return source;
        const target = canvas(angle % 180 ? source.height : source.width, angle % 180 ? source.width : source.height);
        const context = target.getContext('2d');
        context.translate(target.width / 2, target.height / 2);
        context.rotate(angle * Math.PI / 180);
        context.drawImage(source, -source.width / 2, -source.height / 2);
        return target;
    }

    function mergeText(text, ocrText) {
        const parser = root.PassportParser;
        assertSingleDocument(ocrText);
        const original = parser.parse(text);
        const ocr = parser.parse(ocrText);
        if (original.number && ocr.number && original.number !== ocr.number) {
            // Never assemble a person's name from one document with a number from another.
            const best = score(original) >= score(ocr) ? original : ocr;
            return { ...best, requiresReview: true, conflictingData: true,
                warnings: [...best.warnings, 'Document numbers disagree; verify the original document'] };
        }
        const combined = parser.parse(text + '\n' + ocrText);
        if (combined.requiresReview) {
            for (const key of fields) {
                if (original[key] && parser.validateField(key, original[key], original)?.level !== 'error') combined[key] = original[key];
            }
        }
        const validation = parser.validatePassportData(combined);
        return { ...combined, isValid: validation.isValid && !combined.errors.includes('MRZ check digit validation failed'),
            warnings: [...new Set([...combined.warnings, ...validation.warnings])] };
    }

    async function read(file, { pdfjs = root.pdfjsLib, onProgress = () => {} } = {}) {
        if (!file || !Number.isFinite(file.size) || file.size < 0 || file.size > 25 * 1024 * 1024) throw new Error('Invalid file size (25 MB max)');
        if (!root.PassportParser) throw new Error('Passport parser is not loaded');
        const isImage = String(file.type || '').startsWith('image/');
        if (!isImage && file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name || '')) throw new Error('Choose a PDF or image document');
        let worker;
        let workerLanguage = 'eng';
        let pdf;
        let activeCanvas;
        const records = [];
        let skippedPages = 0;
        let pageCount = 1;

        async function recognize(source, text, sourcePage) {
            if (!worker) {
                if (!root.Tesseract?.createWorker) throw new Error('OCR engine is not loaded');
                worker = await root.Tesseract.createWorker('eng', 1, {
                    workerPath: root.chrome.runtime.getURL('lib/tesseract/worker.min.js'),
                    corePath: root.chrome.runtime.getURL('lib/tesseract/'),
                    langPath: root.chrome.runtime.getURL('lib/tesseract/lang'),
                    workerBlobURL: false
                });
            }
            let best = root.PassportParser.parse(text);
            let readableNonDocument = false;
            for (const angle of [0, 90, 270, 180]) {
                const input = rotate(source, angle);
                try {
                    const image = input.toDataURL ? input.toDataURL('image/png') : await input.convertToBlob({ type: 'image/png' });
                    for (const language of ['eng', 'eng+rus']) {
                        if (workerLanguage !== language) {
                            await worker.reinitialize(language, 1);
                            workerLanguage = language;
                        }
                        onProgress({ sourcePage, pageCount, stage: 'ocr', rotation: angle });
                        const response = await worker.recognize(image);
                        const recognized = response.data.text || '';
                        const result = mergeText(text, recognized);
                        if (score(result) > score(best)) best = result;
                        const hasDocumentLabel = /PASSPORT|ПАСПОРТ|IDENTITY|УДОСТОВЕРЕНИЕ|<<|\bN\d{7,9}\b/i.test(recognized);
                        // A sideways or upside-down page also yields plenty of characters, but with low confidence.
                        if (recognized.length > 500 && !hasDocumentLabel && response.data.confidence >= UPRIGHT_CONFIDENCE) readableNonDocument = true;
                        // A complete expired document needs correction, not more attempts at rotating readable text.
                        const onlyExpiryError = candidate(best) && fields.filter(key => ['surname','name','number','birthDate','validDate','gender','nationality'].includes(key)).every(key => !!best[key]) &&
                            best.errors.length === 0 && best.warnings.some(warning => /expired/i.test(warning)) &&
                            best.warnings.every(warning => /expired|manual verification|IIN not found/i.test(warning));
                        if (complete(best) || onlyExpiryError || (!candidate(best) && supportingPage(recognized))) {
                            return { ...best, ocrUsed: true, requiresReview: true, sourcePage };
                        }
                    }
                    // Readable text without a document: other rotations will not find one.
                    if (readableNonDocument && !candidate(best)) break;
                } finally {
                    if (input !== source) input.width = input.height = 0;
                }
            }
            return { ...best, ocrUsed: true, requiresReview: true, sourcePage };
        }

        try {
            if (isImage) {
                const image = new root.Image();
                const imageSource = await readFile(file, 'readAsDataURL');
                await new Promise((resolve, reject) => {
                    image.onload = resolve;
                    image.onerror = () => reject(new Error('Cannot decode document image'));
                    image.src = imageSource;
                });
                const width = image.naturalWidth || image.width;
                const height = image.naturalHeight || image.height;
                if (width * height > 25e6) throw new Error('Document image is too large (25 megapixels max)');
                const scale = Math.min(1, 3600 / Math.max(width, height));
                activeCanvas = canvas(width * scale, height * scale);
                activeCanvas.getContext('2d').drawImage(image, 0, 0, activeCanvas.width, activeCanvas.height);
                records.push(await recognize(activeCanvas, '', 1));
            } else {
                if (!pdfjs) throw new Error('PDF library is not loaded');
                if (pdfjs.GlobalWorkerOptions) pdfjs.GlobalWorkerOptions.workerSrc = root.chrome.runtime.getURL('lib/pdf.worker.min.js');
                const bytes = new Uint8Array(await readFile(file, 'readAsArrayBuffer'));
                pdf = await pdfjs.getDocument({ data: bytes, disableRange: true, disableStream: true, isEvalSupported: false }).promise;
                pageCount = pdf.numPages;
                if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > 30) throw new Error('PDF must contain 1-30 pages; split larger files');
                for (let sourcePage = 1; sourcePage <= pageCount; sourcePage++) {
                    onProgress({ sourcePage, pageCount, stage: 'text' });
                    const page = await pdf.getPage(sourcePage);
                    try {
                        const content = await page.getTextContent();
                        const text = content.items.map(item => item.str).join('\n');
                        assertSingleDocument(text);
                        let data = { ...root.PassportParser.parse(text), ocrUsed: false, sourcePage };
                        if (!complete(data) && !supportingPage(text)) {
                            const base = page.getViewport({ scale: 1 });
                            const viewport = page.getViewport({ scale: Math.min(3, 3600 / Math.max(base.width, base.height)) });
                            activeCanvas = canvas(viewport.width, viewport.height);
                            // Hidden extension documents get no animation frames, and pdf.js waits for one
                            // between drawing steps unless the page is rendered for print.
                            await page.render({ canvasContext: activeCanvas.getContext('2d'), viewport, intent: 'print' }).promise;
                            data = await recognize(activeCanvas, text, sourcePage);
                        }
                        if (candidate(data)) records.push(data);
                        else skippedPages++;
                    } finally {
                        if (activeCanvas) activeCanvas.width = activeCanvas.height = 0;
                        activeCanvas = null;
                        if (page.cleanup) page.cleanup();
                    }
                }
                if (!records.length) throw new Error('No passport or identity card found in PDF; check scan orientation and quality');
            }
            return { records, pageCount, skippedPages };
        } finally {
            if (activeCanvas) activeCanvas.width = activeCanvas.height = 0;
            try { if (worker) await worker.terminate(); }
            finally { if (pdf) await pdf.destroy(); }
        }
    }

    // Parser hosts receive the file as base64: Chrome extension messages are JSON and cannot carry binary data.
    async function readEncoded(message, options) {
        const binary = root.atob(String(message.data || ''));
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
        return read(new root.File([bytes], String(message.name || ''), { type: String(message.type || '') }), options);
    }

    root.DocumentReader = { read, readEncoded };
})(typeof globalThis !== 'undefined' ? globalThis : self);
