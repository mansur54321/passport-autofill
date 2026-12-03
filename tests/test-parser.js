const assert = require('assert');
const fs = require('fs');
const path = require('path');
const SRC = path.join(__dirname, '..', 'src');

const code = fs.readFileSync(path.join(SRC, 'passport-parser.js'), 'utf8');
const PassportParser = new Function('self', code + '\nreturn self.PassportParser;')({});

function test(name, run) {
    try {
        run();
        console.log('PASS ' + name);
    } catch (error) {
        console.error('FAIL ' + name);
        throw error;
    }
}

test('strictly parses real DD.MM.YYYY dates', function() {
    assert(PassportParser.parseDate('29.02.2024') instanceof Date);
    assert.strictEqual(PassportParser.parseDate('31.02.2030'), null);
    assert.strictEqual(PassportParser.parseDate('99.99.9999'), null);
    assert.strictEqual(PassportParser.parseDate('foo.bar.baz'), null);
});

test('rejects malformed passport expiry dates', function() {
    ['31.02.2030', '99.99.9999', 'foo.bar.baz'].forEach(function(date) {
        assert.strictEqual(PassportParser.validatePassportExpiry(date, 'TR').valid, false);
    });
});

test('IIN full validation rejects invalid century and calendar date', function() {
    assert.strictEqual(PassportParser.validateIINFull('900115700019').valid, false);
    assert.strictEqual(PassportParser.validateIINFull('991399300018').valid, false);
    assert.strictEqual(PassportParser.validateIINFull('310299300011').valid, false);
});

test('parser selects a valid IIN after an invalid candidate', function() {
    const parsed = PassportParser.parse('N11223344 DUMMY SARAH 999999999999 900115499990 20.06.2023 19.06.2033');
    assert.strictEqual(parsed.iin, '900115499990');
});

test('TD3 uses ICAO positions, check digits, and unmodified document number', function() {
    const parsed = PassportParser.parseMRZ(
        'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\n' +
        'L898902C36UTO7408122F1204159ZE184226B<<<<<10'
    );
    assert.deepStrictEqual(parsed, {
        surname: 'ERIKSSON',
        name: 'ANNA MARIA',
        number: 'L898902C3',
        documentType: 'passport',
        nationality: 'UTO',
        birthDate: '12.08.1974',
        validDate: '15.04.2012',
        gender: '0'
    });
});

test('TD3 rejects a bad check digit', function() {
    const parsed = PassportParser.parseMRZ(
        'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\n' +
        'L898902C30UTO7408122F1204159ZE184226B<<<<<10'
    );
    assert.strictEqual(parsed, null);
});

test('TD3 preserves unknown sex instead of treating it as female', function() {
    const parsed = PassportParser.parseMRZ(
        'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\n' +
        'L898902C36UTO5001013X3306194ZE184226B<<<<<12'
    );
    assert.strictEqual(parsed.gender, '');
    assert.strictEqual(parsed.birthDate, '01.01.1950');
    assert.strictEqual(parsed.validDate, '19.06.2033');
    assert.strictEqual(PassportParser.validatePassportData({ ...parsed, iin: '' }).isValid, false);
});

test('TD1 parses all three 30-character lines', function() {
    const parsed = PassportParser.parseMRZ(
        'I<UTOD231458907<<<<<<<<<<<<<<<\n' +
        '7408122F1204159UTO<<<<<<<<<<<6\n' +
        'ERIKSSON<<ANNA<MARIA<<<<<<<<<<'
    );
    assert.deepStrictEqual(parsed, {
        surname: 'ERIKSSON',
        name: 'ANNA MARIA',
        number: 'D23145890',
        documentType: 'identity',
        nationality: 'UTO',
        birthDate: '12.08.1974',
        validDate: '15.04.2012',
        gender: '0'
    });
});

test('TD1 rejects a bad composite check digit', function() {
    const parsed = PassportParser.parseMRZ(
        'I<UTOD231458907<<<<<<<<<<<<<<<\n' +
        '7408122F1204159UTO<<<<<<<<<<<0\n' +
        'ERIKSSON<<ANNA<MARIA<<<<<<<<<<'
    );
    assert.strictEqual(parsed, null);
});

test('ordinary I-prefixed OCR labels are not recognized as TD1 MRZ', function() {
    const parsed = PassportParser.parse(
        'IIN\nIDENTITY CARD\nISSUING STATE\n' +
        'N11223344 DUMMY SARAH 900115499990 20.06.2023 19.06.2033'
    );
    assert.strictEqual(parsed.errors.includes('MRZ check digit validation failed'), false);
});

test('MRZ scan skips ordinary I-prefixed OCR labels before valid TD1 and TD3', function() {
    const labels = 'IIN\nIDENTITY CARD\nISSUING STATE\n';
    const td1 = PassportParser.parseMRZ(
        labels +
        'I<UTOD231458907<<<<<<<<<<<<<<<\n' +
        '7408122F1204159UTO<<<<<<<<<<<6\n' +
        'ERIKSSON<<ANNA<MARIA<<<<<<<<<<'
    );
    const td3 = PassportParser.parseMRZ(
        labels +
        'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\n' +
        'L898902C36UTO7408122F1204159ZE184226B<<<<<10'
    );
    assert.strictEqual(td1.number, 'D23145890');
    assert.strictEqual(td3.number, 'L898902C3');
});

test('MRZ scan skips a malformed 30-character TD1 candidate before valid TD3', function() {
    const parsed = PassportParser.parseMRZ(
        'I' + 'A'.repeat(29) + '\n' +
        'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\n' +
        'L898902C36UTO7408122F1204159ZE184226B<<<<<10'
    );
    assert.strictEqual(parsed.number, 'L898902C3');
});

test('partial printed dates retain issue and expiry dates', function() {
    const parsed = PassportParser.parse('N11223344 DUMMY SARAH 900115499990 20.06.2023 19.06.2033');
    assert.strictEqual(parsed.birthDate, '15.01.1990');
    assert.strictEqual(parsed.issueDate, '20.06.2023');
    assert.strictEqual(parsed.validDate, '19.06.2033');
});

test('passport data validation requires key fields and valid dates/IIN', function() {
    const valid = {
        surname: 'DUMMY', name: 'SARAH', number: 'N11223344',
        birthDate: '15.01.1990', validDate: '19.06.2033', iin: '900115499990', gender: '0'
    };
    assert.strictEqual(PassportParser.validatePassportData(valid).isValid, true);
    assert.strictEqual(PassportParser.validatePassportData({ ...valid, name: '' }).isValid, false);
    assert.strictEqual(PassportParser.validatePassportData({ ...valid, surname: 'A' }).isValid, false);
    assert.strictEqual(PassportParser.validatePassportData({ ...valid, validDate: '31.02.2030' }).isValid, false);
    assert.strictEqual(PassportParser.validatePassportData({ ...valid, birthDate: '01.01.2099' }).isValid, false);
    assert.strictEqual(PassportParser.validatePassportData({ ...valid, validDate: '01.01.2020' }).isValid, false);
    assert.strictEqual(PassportParser.validatePassportData({ ...valid, iin: '999999999999' }).isValid, false);
});

test('KAZ passport requires IIN while foreign passport does not', function() {
    const valid = {
        surname: 'ERIKSSON', name: 'ANNA', number: 'L898902C3',
        birthDate: '12.08.1974', validDate: '15.04.2032', iin: '', gender: '0'
    };
    assert.strictEqual(PassportParser.validatePassportData({ ...valid, nationality: 'KAZ' }).isValid, false);
    assert.strictEqual(PassportParser.validatePassportData({ ...valid, nationality: 'UTO' }).isValid, true);
});

test('passport stays valid through its expiry calendar day', function() {
    const now = new Date();
    const today = String(now.getDate()).padStart(2, '0') + '.' + String(now.getMonth() + 1).padStart(2, '0') + '.' + now.getFullYear();
    const data = {
        surname: 'ERIKSSON', name: 'ANNA', number: 'L898902C3', gender: '0',
        birthDate: '12.08.1974', validDate: today, nationality: 'UTO', iin: ''
    };
    assert.strictEqual(PassportParser.validatePassportData(data).isValid, true);
    assert.strictEqual(PassportParser.validatePassportExpiry(today, 'GE').valid, true);
});

test('MRZ plus one printed date keeps that date as issue date', function() {
    const parsed = PassportParser.parse(td3() + '\n16.04.2022');
    assert.strictEqual(parsed.issueDate, '16.04.2022');
});

test('validity period without a birth date is not read as one', function() {
    const dates = text => { const parsed = PassportParser.parse('N11223344 DUMMY SARAH ' + text); return [parsed.birthDate, parsed.issueDate, parsed.validDate]; };
    assert.deepStrictEqual(dates('20.06.2023 19.06.2033'), ['', '20.06.2023', '19.06.2033']);
    assert.deepStrictEqual(dates('16.04.2022 16.04.2032'), ['', '16.04.2022', '16.04.2032']);
    assert.deepStrictEqual(dates('01.01.1968 31.12.1977'), ['', '01.01.1968', '31.12.1977'], 'dates before 1970 too');
    const parsed = PassportParser.parse('N11223344 DUMMY SARAH 20.06.2023 19.06.2033');
    assert.strictEqual(parsed.isValid, false);
    assert(parsed.errors.includes('Birth date not found'));
    // Other layouts read as before.
    assert.deepStrictEqual(dates('15.01.1990 19.06.2033'), ['15.01.1990', '', '19.06.2033']);
    assert.deepStrictEqual(dates('15.01.1990 20.06.2023 19.06.2033'), ['15.01.1990', '20.06.2023', '19.06.2033']);
    assert.deepStrictEqual(dates('15.01.1990'), ['15.01.1990', '', '']);
    // A child's passport issued on a birthday: the later of the two matching dates is the issue date.
    assert.deepStrictEqual(dates('20.06.2018 20.06.2023 19.06.2033'), ['20.06.2018', '20.06.2023', '19.06.2033']);
});

test('IIN is compared with the birth date and gender', function() {
    const person = { birthDate: '15.01.1990', gender: '0' };
    const warning = message => ({ level: 'warning', message });
    assert.strictEqual(PassportParser.validateField('iin', '900115499990', person), null);
    assert.deepStrictEqual(PassportParser.validateField('iin', '900116400005', person), warning('Does not match birth date'));
    assert.deepStrictEqual(PassportParser.validateField('iin', '900115300003', person), warning('Does not match gender'));
    assert.deepStrictEqual(PassportParser.validateField('iin', '900116300009', person), warning('Does not match birth date and gender'));
    assert.strictEqual(PassportParser.validateField('iin', '900116300009'), null, 'nothing to compare with');
    assert.strictEqual(PassportParser.validateField('iin', '900116300009', { birthDate: '15.01', gender: '' }), null, 'unfinished values are not compared');
    // A difference asks for a look and does not block: a corrected document may differ from its IIN.
    const validation = PassportParser.validatePassportData({ surname: 'DUMMY', name: 'SARAH', number: 'N11223344', validDate: '19.06.2033', ...person, iin: '900116300009' });
    assert.strictEqual(validation.isValid, true);
    assert(validation.warnings.includes('iin: Does not match birth date and gender'));
});

test('document whose IIN disagrees with its MRZ needs review', function() {
    for (const [iin, field] of [['900116400005', 'birth date'], ['900115300003', 'gender']]) {
        const parsed = PassportParser.parse(td3({ optional: iin + '<<' }));
        assert.deepStrictEqual([parsed.iin, parsed.birthDate, parsed.gender], [iin, '15.01.1990', '0']);
        assert.strictEqual(parsed.requiresReview, true);
        assert.strictEqual(parsed.isValid, true);
        assert(parsed.warnings.includes('iin: Does not match ' + field));
    }
});

test('printed document labels detect passport versus identity card', function() {
    assert.strictEqual(PassportParser.parse('УДОСТОВЕРЕНИЕ ЛИЧНОСТИ').documentType, 'identity');
    assert.strictEqual(PassportParser.parse('PASSPORT').documentType, 'passport');
});

test('parser never marks bad IIN or missing key fields valid', function() {
    const badIin = PassportParser.parse('N11223344 DUMMY SARAH 999999999999 15.01.1990 20.06.2023 19.06.2033');
    const missingExpiry = PassportParser.parse('N11223344 DUMMY SARAH 900115499990 15.01.1990');
    assert.strictEqual(badIin.isValid, false);
    assert.strictEqual(missingExpiry.isValid, false);
});

test('parser never marks recognized MRZ with bad check digit valid', function() {
    const parsed = PassportParser.parse(
        'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\n' +
        'L898902C30UTO7408122F1204159ZE184226B<<<<<10\n' +
        'N11223344 DUMMY SARAH 900115499990 20.06.2023 19.06.2033'
    );
    assert.strictEqual(parsed.isValid, false);
    const normalized = PassportParser.parse(
        '  p<utoeriksson<<anna<maria<<<<<<<<<<<<<<<<<<<\n' +
        'l898902c30uto7408122f1204159ze184226b<<<<<10\n' +
        'N11223344 DUMMY SARAH 900115499990 20.06.2023 19.06.2033'
    );
    assert.strictEqual(normalized.isValid, false);
});

function checkDigit(value) {
    return String([...value].reduce((sum, char, index) => sum + (char === '<' ? 0 : parseInt(char, 36)) * [7, 3, 1][index % 3], 0) % 10);
}

function td3({ type = 'P<', nationality = 'KAZ', optional = '900115499990<<', optionalDigit = checkDigit(optional) } = {}) {
    const first = (type + nationality + 'ERIKSSON<<ANNA<MARIA').padEnd(44, '<');
    const second = 'L898902C3' + checkDigit('L898902C3') + nationality + '900115' + checkDigit('900115') + 'F330619' + checkDigit('330619') + optional + optionalDigit;
    return first + '\n' + second + checkDigit(second.slice(0, 10) + second.slice(13, 20) + second.slice(21, 43));
}

function td1(type) {
    const first = type + '<KAZD23145890' + checkDigit('D23145890') + '900115499990<<<';
    const second = '900115' + checkDigit('900115') + 'F330619' + checkDigit('330619') + 'KAZ<<<<<<<<<<<';
    return first + '\n' + second + checkDigit(first.slice(5, 30) + second.slice(0, 7) + second.slice(8, 15) + second.slice(18, 29)) + '\n' + 'ERIKSSON<<ANNA<MARIA'.padEnd(30, '<');
}

test('printed labels cannot become confident names', function() {
    const parsed = PassportParser.parse('PASSPORT\nIIN\nIDENTITY CARD\nISSUING STATE\nERIKSSON\nANNA\nN11223344\n900115499990\n20.06.2023\n19.06.2033');
    assert.strictEqual(parsed.surname, 'ERIKSSON');
    assert.strictEqual(parsed.name, 'ANNA');
    assert.strictEqual(parsed.requiresReview, true);
    assert.strictEqual(parsed.isValid, true);
    const labeled = PassportParser.parse('OBSERVATIONS\nUNRELATED HEADER\nPASSPORT\nSURNAME\nСМИТ\nSMITH\nGIVEN NAMES\nДЖЕЙН\nJANE\nNATIONALITY KAZ\nN87654321\n900115499990\n15.01.1990\n14.05.2024\n13.05.2034');
    assert.strictEqual(labeled.surname, 'SMITH');
    assert.strictEqual(labeled.name, 'JANE');
    assert.strictEqual(PassportParser.validateField('surname', 'PAGE'), null, 'explicit valid Latin surnames remain accepted');
    const damaged = PassportParser.parse('PASSPORT\nOBSERVATIONS<<JANE\nN87654321\nKAZ\n900115499990\n15.01.1990\n14.05.2024\n13.05.2034');
    assert.strictEqual(damaged.surname, '', 'known document header is left blank for correction');
    assert.strictEqual(damaged.isValid, false);
    assert.strictEqual(damaged.requiresReview, true);
});

test('names from an incomplete MRZ still require review', function() {
    assert.strictEqual(PassportParser.parse('ERIKSSON<<ANNA<MARIA\nN11223344\n900115499990\n20.06.2023\n19.06.2033').requiresReview, true);
    assert.strictEqual(PassportParser.parse(td3()).requiresReview, false);
});

test('TD1 supports A C and I document designators', function() {
    for (const type of ['A', 'C', 'I']) {
        const parsed = PassportParser.parse(td1(type));
        assert.strictEqual(parsed.documentType, 'identity');
        assert.strictEqual(parsed.iin, '900115499990');
        assert.strictEqual(parsed.isValid, true);
    }
});

test('TD3 supports passport subtypes and optional empty filler check digit', function() {
    for (const type of ['P<', 'PA', 'PS']) {
        const parsed = PassportParser.parse(td3({ type, nationality: 'DEU', optional: '<'.repeat(14), optionalDigit: '<' }));
        assert.strictEqual(parsed.documentType, 'passport');
        assert.strictEqual(parsed.nationality, 'DEU');
        assert.strictEqual(parsed.isValid, true);
        assert.strictEqual(parsed.authority, '');
    }
    assert.strictEqual(PassportParser.parseMRZ(td3({ optionalDigit: '<' })), null, 'nonempty optional data still needs its check digit');
});

test('Kazakhstan IIN is read inside MRZ optional data with printed fallback', function() {
    assert.strictEqual(PassportParser.parse(td3()).iin, '900115499990');
    assert.strictEqual(PassportParser.parse(td3({ optional: '<<<<<<<<<<<<<<' }) + '\n900115499990').iin, '900115499990');
    assert.strictEqual(PassportParser.parse(td3({ optional: '999999999999<<' }) + '\n900115499990').iin, '900115499990');
});

test('foreign MRZ optional numbers are never inferred as Kazakhstan IIN', function() {
    for (const optional of ['123456789012<<', '900115499990<<']) {
        const parsed = PassportParser.parse(td3({ nationality: 'DEU', optional }));
        assert.strictEqual(parsed.iin, '');
        assert.strictEqual(parsed.isValid, true);
    }
    const invalid = PassportParser.parse(td3({ optional: '999999999999<<' }));
    assert.strictEqual(invalid.iin, '');
    assert.strictEqual(invalid.isValid, false, 'Kazakhstan still requires a usable IIN');
});

test('German ICAO D filler nationality normalizes to ISO DEU', function() {
    const parsed = PassportParser.parse(td3({ nationality: 'D<<', optional: '<'.repeat(14) }));
    assert.strictEqual(parsed.nationality, 'DEU');
    assert.strictEqual(parsed.isValid, true);
});

test('repeated birth and expiry dates never become issue date', function() {
    const parsed = PassportParser.parse(td3() + '\n15.01.1990\n19.06.2033\n15.01.1990');
    assert.strictEqual(parsed.issueDate, '');
    assert.strictEqual(PassportParser.parse(td3() + '\n15.01.1990\n20.06.2023\n19.06.2033').issueDate, '20.06.2023');
    assert.strictEqual(PassportParser.parse(td3() + '\n15.01.1990').issueDate, '');
});

test('shared validator rejects invalid names number and issue date', function() {
    const valid = PassportParser.parse(td3());
    for (const [field, value] of [['surname', '123'], ['name', '**'], ['number', 'X'], ['issueDate', '31.02.2030'], ['issueDate', '01.01.2100'], ['issueDate', '14.01.1990']]) {
        assert.strictEqual(PassportParser.validateField(field, value, valid).level, 'error', field + ': ' + value);
        assert.strictEqual(PassportParser.validatePassportData({ ...valid, [field]: value }).isValid, false);
    }
    assert.strictEqual(PassportParser.validateField('surname', "O'NEIL"), null);
    assert.strictEqual(PassportParser.validateField('phone', '+7 (777) 123-45-67'), null);
    assert.strictEqual(PassportParser.validateField('email', 'bad@example').level, 'error');
    assert.strictEqual(PassportParser.validateField('iin', '', { nationality: 'KAZ' }).level, 'error');
    assert.strictEqual(PassportParser.validateField('iin', '', { nationality: 'DEU' }), null);
    assert.strictEqual(PassportParser.validatePassportData({ ...valid, issueDate: '' }).isValid, true);
    assert.strictEqual(PassportParser.validateField('documentType', 'passport'), null);
    assert.strictEqual(PassportParser.validateField('documentType', 'identity'), null);
    assert.strictEqual(PassportParser.validateField('documentType', ''), null);
    assert.strictEqual(PassportParser.validateField('documentType', 'other').level, 'error');
});

test('printed type and number remain usable when PDF headings have no text layer', function() {
    const parsed = PassportParser.parse('P\nKAZ\nN87654321\nSMITH<<JANE\n900115499990\n15.01.1990\n14.05.2024\n13.05.2034');
    assert.strictEqual(parsed.documentType, 'passport');
    assert.strictEqual(parsed.number, 'N87654321');
    assert.strictEqual(parsed.requiresReview, true);
    const identity = PassportParser.parse('УДОСТОВЕРЕНИЕ ЛИЧНОСТИ\nРЕСПУБЛИКА КАЗАХСТАН\nSMITH<<JANE\n087654321\n900115499990\n15.01.1990\n14.05.2024 - 13.05.2034');
    assert.strictEqual(identity.documentType, 'identity');
    assert.strictEqual(identity.number, '087654321');
    assert.strictEqual(identity.isValid, true);
    assert.strictEqual(PassportParser.parse('ACCOUNT\n087654321').number, '', 'unlabeled numbers on non-identity documents are not passport numbers');
});

test('foreign printed passport labels and spaced dates are parsed for review', function() {
    const parsed = PassportParser.parse('PASSPORT\nCOUNTRY CODE UZB\nSURNAME\nSMITH\nGIVEN NAMES\nJANE\nPASSPORT No.\nFA7654321\nF\nDATE OF BIRTH\n15 01 1990\nDATE OF ISSUE\n14 05 2024\nDATE OF EXPIRY\n13 05 2034');
    assert.strictEqual(parsed.number, 'FA7654321');
    assert.strictEqual(parsed.nationality, 'UZB');
    assert.strictEqual(parsed.surname, 'SMITH');
    assert.strictEqual(parsed.name, 'JANE');
    assert.strictEqual(parsed.birthDate, '15.01.1990');
    assert.strictEqual(parsed.issueDate, '14.05.2024');
    assert.strictEqual(parsed.validDate, '13.05.2034');
    assert.strictEqual(parsed.isValid, true);
    assert.strictEqual(parsed.requiresReview, true);
});

test('malformed MRZ country does not overwrite explicit printed nationality', function() {
    const text = td3({nationality:'KA2'}) + '\nNATIONALITY KAZ\n900115499990';
    const parsed = PassportParser.parse(text);
    assert.strictEqual(parsed.nationality, 'KAZ');
    assert.strictEqual(parsed.isValid, true);
    assert.strictEqual(parsed.requiresReview, true, 'unchecked country OCR corrections require review');
    const unknown = PassportParser.parse(td3({nationality:'023',optional:'<<<<<<<<<<<<<<'}));
    assert.strictEqual(unknown.isValid, false, 'unrecoverable citizenship is not guessed from issuer');
});

// Synthetic document of tests/e2e/fixtures; the noisy lines below are what Tesseract returned for its scans.
const DATA_LINE = 'N123456785KAZ9001158F3302266900115400006<<28';
const VISUAL_ZONE = 'PASSPORT\nType / Tun Passport No. / Ne nacnopra\nP N12345678\nSurname / ®amumsa Given names / Uma\nTESTOVA ANNA\n';

function assertFixtureDocument(parsed, label) {
    assert.deepStrictEqual([parsed.surname, parsed.name, parsed.number, parsed.birthDate, parsed.validDate, parsed.iin, parsed.gender, parsed.nationality],
        ['TESTOVA', 'ANNA', 'N12345678', '15.01.1990', '26.02.2033', '900115400006', '0', 'KAZ'], label);
    assert.deepStrictEqual(parsed.errors, [], label);
    assert.strictEqual(parsed.isValid, true, label);
    assert.strictEqual(parsed.requiresReview, true, label);
    assert(parsed.warnings.includes('Names require manual verification'), label);
}

test('checked MRZ data line is used although OCR garbled the names line', function() {
    for (const namesLine of [
        'P<KAZTESTOVA<<ANNAK<KKKLKLKLKLKLKLLLLLLKLKLKLLLLLLLLKL',
        'P<KAZTESTOVA<<ANNAK<K<K<KKLLLLLLLKLLLLLLLLI LLL LLL',
        'PcKAZTESTOVA<<ANNAc cece dee cde dedi deeded cvs',
        'Р<КАХТЕ5ЗТОМА<<АММА<<<<<<<<<<<<<<<<<<<<<<<<<',
        'P<KAZTE5TOVA<<ANNA<<<<<<<<<<<<<<<<<<<<<<<<<<'
    ]) {
        assertFixtureDocument(PassportParser.parse(VISUAL_ZONE + namesLine + '\n' + DATA_LINE), namesLine);
    }
    assertFixtureDocument(PassportParser.parse(VISUAL_ZONE + 'N12345678 5KAZ9001158F33022 66900115400006<<28'), 'data line with spaces and no names line');
});

test('clean MRZ names need no review and misread filler does', function() {
    const clean = PassportParser.parse('PASSPORT\n' + 'P<KAZTESTOVA<<ANNA'.padEnd(44, '<') + '\n' + DATA_LINE);
    assert.deepStrictEqual([clean.surname, clean.name, clean.requiresReview, clean.isValid], ['TESTOVA', 'ANNA', false, true]);

    const names = line => {
        const parsed = PassportParser.parseMRZ(line + '\n' + DATA_LINE);
        return [parsed.surname, parsed.name, !!parsed.namesUncertain];
    };
    assert.deepStrictEqual(names('P<KAZTESTOVA<<ANNA'.padEnd(44, 'K')), ['TESTOVA', 'ANNA', true], 'filler read as K');
    assert.deepStrictEqual(names('P<KAZTESTOVA<<ANNA<K'.padEnd(44, '<')), ['TESTOVA', 'ANNA', true], 'lone K after the name');
    assert.deepStrictEqual(names('P<KAZTESTOVA<<ANNA<<<<<<<<<K'.padEnd(44, '<')), ['TESTOVA', 'ANNA', true], 'letter inside the filler');
    assert.deepStrictEqual(names('P<KAZTESTOVA<<ANNA<<<<<<<<'), ['TESTOVA', 'ANNA', true], 'short line');
    assert.deepStrictEqual(names('P<KAZTESTOVA<<ANNAc cece dee cde dedi deeded cvs'), ['TESTOVA', 'ANNA', true], 'filler read as lowercase letters');
    assert.deepStrictEqual(names('P<KAZTESTOVA<<ANNA<<<<<<<c'.padEnd(44, '<')), ['TESTOVA', 'ANNA', true], 'one lowercase letter in a line of the right length');
    assert.deepStrictEqual(names('ANNA\n' + 'P<KAZTESTOVA<<ANNACCECE'.padEnd(44, '<')), ['TESTOVA', 'ANNA', true], 'printed name ends before other misread filler');
    assert.deepStrictEqual(names('p<kaztestova<<anna'.padEnd(44, '<')), ['TESTOVA', 'ANNA', false], 'line that is lowercase throughout');
    assert.deepStrictEqual(names('P<KAZTESTOVA<<KIRILL'.padEnd(44, '<')), ['TESTOVA', 'KIRILL', false], 'name that ends with L');
    assert.deepStrictEqual(names('P<KAZTESTOVA<<MALIK<KIRILL'.padEnd(44, '<')), ['TESTOVA', 'MALIK KIRILL', false], 'two names that end with K and L');
    assert.deepStrictEqual(names('MALIK\n' + 'P<KAZTESTOVA<<MALIKK'.padEnd(44, '<')), ['TESTOVA', 'MALIK', true], 'printed name decides where the filler starts');
    assert.deepStrictEqual(names('ANNAK\n' + 'P<KAZTESTOVA<<ANNAK'.padEnd(44, '<')), ['TESTOVA', 'ANNAK', false], 'printed name confirms a K ending');
    assert.deepStrictEqual(names('P<KAZTESTOVAK<ANNA'.padEnd(44, '<')), ['', '', true], 'separator between surname and name is lost');
    assert.strictEqual(names('PKAZTESTOVA<<ANNA'.padEnd(43, '<'))[2], true, 'line that lost a character');
});

test('identity card keeps its checked data when OCR garbled the names line', function() {
    const [first, second] = td1('I').split('\n');
    const parsed = PassportParser.parse('IDENTITY CARD\nSURNAME\nERIKSSON\nGIVEN NAMES\nANNA\n' + first + '\n' + second + '\nERIKSSON<<ANNAKKLKKKLLLLKKKLLKKK');
    assert.deepStrictEqual([parsed.surname, parsed.name, parsed.number, parsed.birthDate, parsed.validDate, parsed.iin, parsed.documentType],
        ['ERIKSSON', 'ANNA', 'D23145890', '15.01.1990', '19.06.2033', '900115499990', 'identity']);
    assert.strictEqual(parsed.isValid, true);
    assert.strictEqual(parsed.requiresReview, true);
    assert.deepStrictEqual(parsed.errors, []);
});

test('names printed under side by side labels are split, surname first', function() {
    const parsed = PassportParser.parse('PASSPORT\nSurname / Фамилия Given names / Имя\nTESTOVA ANNA MARIA\nN12345678\n900115400006\n15.01.1990\n26.02.2033');
    assert.deepStrictEqual([parsed.surname, parsed.name, parsed.requiresReview], ['TESTOVA', 'ANNA MARIA', true]);
    const stacked = PassportParser.parse('PASSPORT\nSURNAME\nVAN DAM\nGIVEN NAMES\nANNA\nN12345678\n900115400006\n15.01.1990\n26.02.2033');
    assert.deepStrictEqual([stacked.surname, stacked.name], ['VAN DAM', 'ANNA'], 'separate labels keep a two-word surname');
});
