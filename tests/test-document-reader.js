const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const SRC = path.join(__dirname, '..', 'src');
const sample = 'PASSPORT\nP KAZ N87654321\nSMITH<<JANE\n900115499990\n15.01.1990\n14.05.2024\n13.05.2034\nF';
function mrz(number) {
    const check = value => String([...value].reduce((sum,char,index)=>sum+(char==='<'?0:parseInt(char,36))*[7,3,1][index%3],0)%10);
    const first = 'P<DEUSMITH<<JANE'.padEnd(44,'<');
    const second = number + check(number) + 'DEU900115' + check('900115') + 'F340513' + check('340513') + '<'.repeat(14) + '0';
    return first+'\n'+second+check(second.slice(0,10)+second.slice(13,20)+second.slice(21,43));
}
function harness(pages, recognize = () => '') {
    const calls = { workers: 0, terminated: 0, destroyed: 0, ocr: 0 };
    const context = { console, Blob, File, atob, Uint8Array, FileReader: class {
        readAsArrayBuffer(file) { calls.file = file; this.result = new ArrayBuffer(1); this.onload(); }
        readAsDataURL(file) { this.result = 'synthetic-image'; this.onload(); }
    }, chrome: { runtime: { getURL: value => value } } };
    context.Image = class { naturalWidth = 1200; naturalHeight = 800; page = 1; set src(value) { this.onload(); } };
    context.globalThis = context;
    context.self = context;
    context.document = { createElement() {
        const canvas = { width: 0, height: 0, page: 0, angle: 0,
            toDataURL() { return JSON.stringify({ page: this.page, angle: this.angle }); } };
        canvas.getContext = () => ({ canvas, translate() {}, rotate(angle) { canvas.angle = Math.round(angle * 180 / Math.PI); },
            drawImage(source) { canvas.page = source.page; }, clearRect() {} });
        return canvas;
    } };
    let language = 'eng';
    context.Tesseract = { async createWorker(language, engine, options) {
        assert.strictEqual(language, 'eng');
        assert.strictEqual(engine, 1);
        assert.strictEqual(options.workerBlobURL, false);
        calls.workers++;
        return { async reinitialize(next) { language = next; },
            async recognize(image) {
                calls.ocr++;
                const output = recognize(JSON.parse(image), language);
                return { data: typeof output === 'string' ? { text: output, confidence: 90 } : output };
            },
            async terminate() { calls.terminated++; } };
    } };
    const pdfjs = { GlobalWorkerOptions: {}, getDocument(options) {
        assert.strictEqual(options.isEvalSupported, false);
        return { promise: Promise.resolve({ numPages: pages.length,
            async getPage(number) { return { async getTextContent() { return { items: [{ str: pages[number - 1] }] }; },
                getViewport({scale}) { return {width: 1000 * scale,height: 1500 * scale}; },
                render({canvasContext}) { canvasContext.canvas.page = number; return {promise: Promise.resolve()}; }, cleanup() {} }; },
            async destroy() { calls.destroyed++; } }) };
    } };
    for (const file of ['passport-parser.js', 'lib/document-reader.js']) vm.runInNewContext(fs.readFileSync(path.join(SRC, file), 'utf8'), context);
    return { reader: context.DocumentReader, pdfjs, calls, context };
}
async function main() {
    let setup = harness([sample, 'BANK STATEMENT\nAccount transactions and balance only', sample.replace('N87654321','N76543210')]);
    let result = await setup.reader.read({size:1,type:'application/pdf'},{pdfjs:setup.pdfjs});
    assert.strictEqual(result.records.length,2);
    assert.strictEqual(result.pageCount,3);
    assert.strictEqual(result.skippedPages,1);
    assert.deepStrictEqual(Array.from(result.records, p=>p.sourcePage),[1,3]);
    assert.strictEqual(setup.calls.destroyed,1);

    setup = harness([sample]);
    result = await setup.reader.readEncoded({name:'one.pdf',type:'application/pdf',data:Buffer.from([37,80,68,70,0,255]).toString('base64')},{pdfjs:setup.pdfjs});
    assert.strictEqual(result.records[0].number,'N87654321');
    assert.deepStrictEqual([setup.calls.file.name,setup.calls.file.type,setup.calls.file.size],['one.pdf','application/pdf',6]);
    assert.deepStrictEqual(Array.from(new Uint8Array(await setup.calls.file.arrayBuffer())),[37,80,68,70,0,255],'file bytes survive the message');
    await assert.rejects(setup.reader.readEncoded({name:'notes.txt',type:'text/plain',data:'AA=='},{pdfjs:setup.pdfjs}),/PDF or image/);

    setup = harness(['',''], ({page},language) => language === 'eng+rus' ? sample.replace('N87654321',page === 1 ? 'N87654321' : 'N76543210') : '');
    result = await setup.reader.read({size:1,type:'application/pdf'},{pdfjs:setup.pdfjs});
    assert.strictEqual(result.records.length,2);
    assert(result.records.every(record=>record.ocrUsed && record.requiresReview));
    assert.strictEqual(setup.calls.workers,1);
    assert.strictEqual(setup.calls.terminated,1);

    const valueLayer = 'SMITH<<JANE\n087654321\n900115499990\n15.01.1990\n14.05.2024\n13.05.2034';
    setup = harness([valueLayer],()=> 'УДОСТОВЕРЕНИЕ ЛИЧНОСТИ\nРЕСПУБЛИКА КАЗАХСТАН');
    result = await setup.reader.read({size:1,type:'application/pdf'},{pdfjs:setup.pdfjs});
    assert.strictEqual(result.records[0].documentType,'identity');
    assert.strictEqual(result.records[0].number,'087654321');
    assert.strictEqual(result.records[0].surname,'SMITH');
    assert.strictEqual(result.records[0].iin,'900115499990');

    setup = harness([''],({angle})=>angle===270 ? sample : '');
    result = await setup.reader.read({size:1,type:'application/pdf'},{pdfjs:setup.pdfjs});
    assert.strictEqual(result.records[0].number,'N87654321');
    assert.strictEqual(setup.calls.ocr,5,'two languages per rotation, stop at the first complete reading');

    // A rotated scan yields long low-confidence garbage; it must not end the search for the right rotation.
    const garbage = 'SSSS VYNNVYV HUM NIE '.repeat(30);
    setup = harness([''],({angle})=>angle===180 ? sample : { text: garbage, confidence: 45 });
    result = await setup.reader.read({size:1,type:'application/pdf'},{pdfjs:setup.pdfjs});
    assert.strictEqual(result.records[0].number,'N87654321','document is found at the last rotation');
    assert.strictEqual(setup.calls.ocr,7);

    setup = harness([sample,''],()=>({ text: 'Dear customer, this letter confirms your booking. '.repeat(12), confidence: 90 }));
    result = await setup.reader.read({size:1,type:'application/pdf'},{pdfjs:setup.pdfjs});
    assert.deepStrictEqual([result.records.length,result.skippedPages],[1,1]);
    assert.strictEqual(setup.calls.ocr,2,'a confidently read page without a document is not rotated');

    setup = harness(Array(31).fill(sample));
    await assert.rejects(setup.reader.read({size:1,type:'application/pdf'},{pdfjs:setup.pdfjs}),/30/);
    assert.strictEqual(setup.calls.destroyed,1);
    await assert.rejects(setup.reader.read({size:26*1024*1024,type:'application/pdf'},{pdfjs:setup.pdfjs}),/25 MB/);

    setup = harness([''],()=> {throw new Error('OCR failed');});
    await assert.rejects(setup.reader.read({size:1,type:'application/pdf'},{pdfjs:setup.pdfjs}),/OCR failed/);
    assert.strictEqual(setup.calls.terminated,1);
    assert.strictEqual(setup.calls.destroyed,1);

    setup = harness([],()=> 'UNREADABLE SYNTHETIC IMAGE');
    result = await setup.reader.read({size:1,type:'image/jpeg'});
    assert.strictEqual(result.records.length,1, 'image remains editable even when no fields are recognized');
    assert.strictEqual(result.records[0].isValid,false);
    assert.strictEqual(result.records[0].requiresReview,true);
    assert.strictEqual(setup.calls.ocr,8,'four rotations in two languages, no repeated passes');
    assert.strictEqual(setup.calls.terminated,1);

    setup = harness([sample.replace('KAZ','').replace('PASSPORT','')],()=>sample.replace('N87654321','N76543210').replace('SMITH','BROWN'));
    result = await setup.reader.read({size:1,type:'application/pdf'},{pdfjs:setup.pdfjs});
    const record = result.records[0];
    assert.strictEqual(record.conflictingData,true);
    assert(record.number === 'N87654321' ? record.surname === 'SMITH' : record.surname === 'BROWN', 'conflicting documents never merge identities');
    assert.strictEqual(record.requiresReview,true);

    setup = harness([mrz('N87654321')+'\n'+mrz('N76543210')]);
    await assert.rejects(setup.reader.read({size:1,type:'application/pdf'},{pdfjs:setup.pdfjs}),/Multiple documents.*page/);
    assert.strictEqual(setup.calls.destroyed,1);
    setup = harness([mrz('N87654321')+'\n'+mrz('N87654321')]);
    result = await setup.reader.read({size:1,type:'application/pdf'},{pdfjs:setup.pdfjs});
    assert.strictEqual(result.records.length,1,'duplicate same-document MRZ is not treated as multiple people');
    console.log('Document reader behavior tests passed');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
