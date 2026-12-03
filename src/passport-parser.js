if (typeof self !== 'undefined' && self.PassportParser) {
    // Already loaded — skip
} else {
const PassportParser = (function() {
    const BLACKLIST_WORDS = [
        'PASSPORT', 'CODE', 'STATE', 'KAZ', 'SURNAME', 'GIVEN', 'NAMES',
        'NATIONALITY', 'DATE', 'BIRTH', 'SEX', 'PLACE', 'ISSUE', 'EXPIRY',
        'AUTHORITY', 'MINISTRY', 'INTERNAL', 'AFFAIRS', 'REPUBLIC', 'KAZAKHSTAN',
        'ID', 'MRZ', 'DOCUMENT', 'TYPE', 'OF', 'THE', 'IIN', 'IDENTITY', 'CARD',
        'ISSUING', 'PERSONAL', 'NUMBER', 'NAME', 'FIRST', 'LAST', 'VALID', 'UNTIL', 'COUNTRY', 'OBSERVATIONS'
    ];

    function validateIIN(iin) {
        if (!iin || iin.length !== 12 || !/^\d{12}$/.test(iin)) {
            return false;
        }
        // Reject all-same-digit IINs (000000000000, 111111111111, etc.)
        if (/^(\d)\1{11}$/.test(iin)) {
            return false;
        }

        const weights1 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
        const weights2 = [3, 4, 5, 6, 7, 8, 9, 10, 11, 1, 2];

        let sum1 = 0;
        for (let i = 0; i < 11; i++) {
            sum1 += parseInt(iin[i]) * weights1[i];
        }
        let checkDigit = sum1 % 11;
        if (checkDigit === 10) {
            let sum2 = 0;
            for (let i = 0; i < 11; i++) {
                sum2 += parseInt(iin[i]) * weights2[i];
            }
            checkDigit = sum2 % 11;
        }

        return checkDigit === parseInt(iin[11]);
    }

    function validateIINFull(iin) {
        if (!iin || iin.length !== 12 || !/^\d{12}$/.test(iin)) {
            return { valid: false, error: 'IIN must be 12 digits' };
        }

        if (!validateIIN(iin)) {
            return { valid: false, error: 'Invalid checksum' };
        }

        const century = parseInt(iin[6]);
        if (century < 1 || century > 6) {
            return { valid: false, error: 'Invalid century/gender digit' };
        }

        const year = (17 + Math.ceil(century / 2)) + iin.substring(0, 2);
        const month = iin.substring(2, 4);
        const day = iin.substring(4, 6);
        const birthDate = day + '.' + month + '.' + year;
        const parsedBirthDate = parseDate(birthDate);
        if (!parsedBirthDate || parsedBirthDate > new Date()) {
            return { valid: false, error: 'Invalid birth date' };
        }

        return {
            valid: true,
            info: {
                birthDate,
                gender: (century % 2 === 1) ? '1' : '0'
            }
        };
    }

    function extractFromIIN(iin) {
        const result = validateIINFull(iin);
        return result.valid ? result.info : null;
    }

    function isTD1Line(line) {
        return /^[ACI][A-Z<][A-Z0-9<]{28}$/.test(line);
    }

    function isTD3Line(line) {
        return /^P[A-Z<][A-Z0-9<]{42}$/.test(line);
    }

    // The lines that carry check digits are looked up on their own: OCR often garbles the
    // names line of a document whose data line it reads correctly.
    function parseMRZ(text) {
        const raw = text.split('\n').map(l => l.trim()).filter(Boolean);
        const lines = raw.map(line => line.toUpperCase());
        const compact = lines.map(line => line.replace(/\s+/g, ''));
        const namesLine = index => (raw[index] || '').replace(/\s+/g, ''); // keeps its case for parseNames
        const printed = new Set(lines.filter(line => !line.includes('<')).join(' ').match(/\b[A-Z]{2,}\b/g) || []);
        let sawCandidate = false;

        for (let i = 0; i < lines.length; i++) {
            const parsed = parseTD1(compact[i], compact[i + 1] || '', namesLine(i + 2), printed) ||
                parseTD3(namesLine(i - 1), compact[i], printed);
            if (parsed) return parsed;
            if (isTD1Line(lines[i]) || isTD3Line(lines[i]) || lines[i].startsWith('P<')) sawCandidate = true;
        }

        if (sawCandidate) return null;

        const mrzMatch = text.match(/([A-Z]+)<<([A-Z]+(?:<[A-Z]+)*)/);
        if (mrzMatch) {
            return {
                surname: mrzMatch[1],
                name: mrzMatch[2].replace(/<+/g, ' ').trim(),
                number: null,
                nationality: null,
                birthDate: null,
                validDate: null,
                gender: null
            };
        }

        return null;
    }

    function mrzCheckDigit(value) {
        const weights = [7, 3, 1];
        const sum = value.split('').reduce((total, char, index) => {
            const digit = char === '<' ? 0 : (/\d/.test(char) ? parseInt(char) : char.charCodeAt(0) - 55);
            return total + digit * weights[index % 3];
        }, 0);
        return String(sum % 10);
    }

    // The names zone has no check digit, and OCR reads its '<' filler as letters: lowercase ones
    // (the zone itself has none) or K and L. printed: words of the visual zone, which show
    // where a name ends and misread filler begins.
    function parseNames(rawZone, length, printed) {
        const zone = /[A-Z]/.test(rawZone) ? rawZone.replace(/[a-z]/g, '<') : rawZone.toUpperCase();
        const parts = zone.split('<<');
        if (parts.length < 2) return { surname: '', name: '', uncertain: true };
        const surname = parts[0].replace(/<+/g, ' ').trim();
        const given = [];
        let uncertain = zone !== rawZone.toUpperCase() || zone.length !== length || !/^[A-Z<]+$/.test(zone) || /[^<]/.test(parts.slice(2).join(''));
        for (const token of parts[1].split('<').filter(Boolean)) {
            const prefixes = Array.from({ length: Math.max(0, token.length - 3) }, (_, index) => token.slice(0, token.length - 1 - index));
            const stem = token.replace(/[KL]+$/, '');
            const name = !/^[A-Z]+$/.test(token) ? '' : printed.has(token) ? token :
                prefixes.find(prefix => printed.has(prefix) && !BLACKLIST_WORDS.includes(prefix)) ??
                (token.length - stem.length > 2 || (!stem && given.length) ? stem : token);
            if (name) given.push(name);
            if (name !== token) {
                uncertain = true;
                break;
            }
        }
        // Without given names the separator was probably misread and the surname holds both.
        const readable = /^[A-Z ]+$/.test(surname) && given.length > 0;
        return { surname: readable ? surname : '', name: given.join(' '), uncertain: uncertain || !readable };
    }

    function parseSex(value) {
        return value === 'M' ? '1' : value === 'F' ? '0' : '';
    }

    function parsePrintedNames(text) {
        const lines = text.toUpperCase().split('\n').map(line => line.trim()).filter(Boolean);
        const result = {};
        for (const [field, label] of [['surname', /\bSURNAME\b|\bLAST NAME\b/], ['name', /\bGIVEN NAMES?\b|\bFIRST NAME\b/]]) {
            const index = lines.findIndex(line => label.test(line));
            if (index < 0) continue;
            const values = [lines[index].split(label).pop().replace(/^[: /-]+/, '')];
            for (const line of lines.slice(index + 1, index + 5)) {
                if (/SURNAME|GIVEN NAMES?|NATIONALITY|DATE|SEX|AUTHORITY|PASSPORT/.test(line)) break;
                values.push(line);
            }
            const names = values.filter(value => /^[A-Z]{2,}(?:[ '-][A-Z]{2,})*$/.test(value) && !value.split(' ').some(word => BLACKLIST_WORDS.includes(word)));
            if (names.length) result[field] = names[names.length - 1];
        }
        // Labels printed side by side put both values on one line, surname first.
        if (result.surname && result.surname === result.name && result.surname.includes(' ')) {
            const words = result.surname.split(' ');
            result.surname = words[0];
            result.name = words.slice(1).join(' ');
        }
        return result;
    }

    function parseTD1(line1, line2, line3, printed) {
        if (!isTD1Line(line1) || !/^[A-Z0-9<]{30}$/.test(line2) ||
            mrzCheckDigit(line1.slice(5, 14)) !== line1[14] ||
            mrzCheckDigit(line2.slice(0, 6)) !== line2[6] ||
            mrzCheckDigit(line2.slice(8, 14)) !== line2[14] ||
            mrzCheckDigit(line1.slice(5, 30) + line2.slice(0, 7) + line2.slice(8, 15) + line2.slice(18, 29)) !== line2[29]) {
            return null;
        }

        const names = parseNames(line3, 30, printed);
        const birthDate = formatMRZDate(line2.slice(0, 6), 'birth');
        const validDate = formatMRZDate(line2.slice(8, 14), 'expiry');
        const nationality = line2.slice(15, 18).replace(/</g, '');
        const iin = nationality === 'KAZ' ? parseIIN(line1.slice(15, 30)) : '';
        if (!birthDate || !validDate) return null;

        return {
            surname: names.surname,
            name: names.name,
            ...(names.uncertain ? { namesUncertain: true } : {}),
            number: line1.slice(5, 14).replace(/<+$/, ''),
            documentType: 'identity',
            nationality: nationality === 'D' ? 'DEU' : nationality,
            ...(validateIINFull(iin).valid ? { iin } : {}),
            birthDate,
            validDate,
            gender: parseSex(line2[7])
        };
    }

    function parseTD3(line1, line2, printed) {
        if (!/^[A-Z0-9<]{44}$/.test(line2) ||
            mrzCheckDigit(line2.slice(0, 9)) !== line2[9] ||
            mrzCheckDigit(line2.slice(13, 19)) !== line2[19] ||
            mrzCheckDigit(line2.slice(21, 27)) !== line2[27] ||
            (mrzCheckDigit(line2.slice(28, 42)) !== line2[42] && !(line2.slice(28, 42) === '<'.repeat(14) && line2[42] === '<')) ||
            mrzCheckDigit(line2.slice(0, 10) + line2.slice(13, 20) + line2.slice(21, 43)) !== line2[43]) {
            return null;
        }

        const names = parseNames(/^P[A-Z<]/i.test(line1) ? line1.slice(5) : '', 39, printed);
        const birthDate = formatMRZDate(line2.slice(13, 19), 'birth');
        const validDate = formatMRZDate(line2.slice(21, 27), 'expiry');
        const nationality = line2.slice(10, 13).replace(/</g, '');
        const iin = nationality === 'KAZ' ? parseIIN(line2.slice(28, 42)) : '';
        if (!birthDate || !validDate) return null;

        return {
            surname: names.surname,
            name: names.name,
            ...(names.uncertain ? { namesUncertain: true } : {}),
            number: line2.slice(0, 9).replace(/<+$/, ''),
            documentType: 'passport',
            nationality: nationality === 'D' ? 'DEU' : nationality,
            ...(validateIINFull(iin).valid ? { iin } : {}),
            birthDate,
            validDate,
            gender: parseSex(line2[20])
        };
    }

    function formatMRZDate(mrzDate, kind) {
        if (!/^\d{6}$/.test(mrzDate)) return '';

        const shortYear = parseInt(mrzDate.slice(0, 2));
        const currentYear = new Date().getFullYear();
        let fullYear = Math.floor(currentYear / 100) * 100 + shortYear;
        if (kind === 'birth' && parseDate(mrzDate.slice(4, 6) + '.' + mrzDate.slice(2, 4) + '.' + fullYear) > new Date()) fullYear -= 100;
        if (kind === 'expiry' && Math.abs(fullYear - 100 - currentYear) < Math.abs(fullYear - currentYear)) fullYear -= 100;
        const formatted = mrzDate.slice(4, 6) + '.' + mrzDate.slice(2, 4) + '.' + fullYear;
        return parseDate(formatted) ? formatted : '';
    }

    function parseDate(value) {
        const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value || '');
        if (!match) return null;
        const day = parseInt(match[1]);
        const month = parseInt(match[2]);
        const year = parseInt(match[3]);
        const date = new Date(0);
        date.setHours(0, 0, 0, 0);
        date.setFullYear(year, month - 1, day);
        return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
    }

    // A document is valid for a whole number of years: until the day it was issued on or the day before.
    function isValidityPeriod(issued, expiry) {
        return [0, 1].some(days => {
            const end = parseDate(expiry);
            end.setDate(end.getDate() + days);
            const years = end.getFullYear() - parseDate(issued).getFullYear();
            return years >= 1 && years <= 20 && end.getMonth() === parseDate(issued).getMonth() && end.getDate() === parseDate(issued).getDate();
        });
    }

    function parseDates(text, known) {
        const dateRegex = /\b(\d{2})[ .\/-]+(\d{2})[ .\/-]+(\d{4})\b/g;
        const dates = [...new Set(Array.from(text.matchAll(dateRegex), match => match.slice(1).join('.')).filter(parseDate))].sort((a, b) => parseDate(a) - parseDate(b));
        // The earliest date is the birth date unless it starts the validity period: then the birth date was not read.
        const expiry = parseDate(known.validDate) ? known.validDate : dates[dates.length - 1];
        const issued = dates.filter(date => date !== expiry && isValidityPeriod(date, expiry)).pop();
        const birthDate = known.birthDate || (dates[0] !== issued && dates[0]) || '';
        const afterBirth = birthDate ? dates.filter(date => parseDate(date) > parseDate(birthDate)) : dates;
        const validDate = known.validDate || afterBirth[afterBirth.length - 1] || '';
        const issueDates = afterBirth.filter(date => parseDate(date) < parseDate(validDate) && parseDate(date) <= new Date());
        // ponytail: infer only one date between known DOB and expiry; ambiguous layouts need labeled-date parsing.
        return { birthDate, validDate, issueDate: issueDates.length === 1 ? issueDates[0] : '' };
    }

    function parsePassportNumber(text, documentType) {
        const passportMatch = text.match(/N(\d{8,9})/);
        if (passportMatch) return 'N' + passportMatch[1];
        const labeled = text.match(/(?:PASSPORT|DOCUMENT)\s*(?:NO\.?|NUMBER|#|№)\s*[:.-]?\s*([A-Z0-9]{6,16})\b/i);
        if (labeled && /\d/.test(labeled[1])) return labeled[1].toUpperCase();
        const identity = documentType === 'identity' && text.match(/^\s*(\d{9})\s*$/m);
        return identity ? identity[1] : '';
    }

    function parseNationality(text) {
        const labeled = text.match(/(?:NATIONALITY|COUNTRY CODE|CODE OF STATE)[ \t:/-]*(?:\r?\n[ \t]*)?([A-Z]{3})\b/i);
        if (labeled) return labeled[1].toUpperCase();
        if (/\bKAZ\b|KAZAKHSTAN|КАЗАХСТАН|ҚАЗАҚСТАН/i.test(text)) return 'KAZ';
        if (/\bUZB\b|UZBEKISTAN|УЗБЕКИСТАН/i.test(text)) return 'UZB';
        return '';
    }

    function parseIIN(text) {
        const candidates = text.match(/\b\d{12}\b/g) || [];
        return candidates.find(iin => validateIINFull(iin).valid) || candidates[0] || '';
    }

    function parseGender(text) {
        if (/\bF\b/.test(text) || text.includes('Ж/F') || text.includes('ЖЕН')) return '0';
        if (/\bM\b/.test(text) || text.includes('М/M') || text.includes('МУЖ')) return '1';
        return '';
    }

    function parseAuthority(text) {
        const match = text.match(/(?:MIA OF KAZAKHSTAN|MINISTRY OF INTERNAL AFFAIRS(?: OF KAZAKHSTAN)?)/i);
        return match ? match[0].toUpperCase() : '';
    }

    function validateField(fieldName, rawValue, context = {}) {
        const value = String(rawValue ?? '').trim();
        const error = message => ({ level: 'error', message });
        const required = context.required || (fieldName === 'iin' && /^(KAZ|KZ)$/i.test(context.nationality || ''));
        if (!value) return required ? error('Required field') : null;
        if (fieldName === 'surname' || fieldName === 'name') {
            return value.length >= 2 && /^[A-Z]+(?:[ '-][A-Z]+)*$/.test(value) ? null : error('Use at least 2 uppercase Latin letters A-Z');
        }
        if (['birthDate', 'issueDate', 'validDate'].includes(fieldName)) {
            const date = parseDate(value);
            if (!date) return error('Invalid date (DD.MM.YYYY)');
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            if (fieldName === 'birthDate') return date > today ? error('Birth date cannot be in the future') : null;
            if (fieldName === 'issueDate') {
                if (date > today) return error('Issue date cannot be in the future');
                if (parseDate(context.birthDate) && date < parseDate(context.birthDate)) return error('Issue date cannot be before birth date');
                if (parseDate(context.validDate) && date > parseDate(context.validDate)) return error('Issue date cannot be after expiry date');
                return null;
            }
            if (date < today) return error('Passport expired');
            if (parseDate(context.issueDate) && date < parseDate(context.issueDate)) return error('Expiry date cannot be before issue date');
            if ((date - today) / (1000 * 60 * 60 * 24 * 30) < 6) return { level: 'warning', message: 'Less than 6 months remaining' };
            return null;
        }
        if (fieldName === 'number') return /^[A-Z0-9]{2,16}$/.test(value) ? null : error('Use 2-16 uppercase Latin letters or digits');
        if (fieldName === 'iin') {
            const iin = validateIINFull(value);
            if (!iin.valid) return error('Invalid IIN');
            // An IIN holds its owner's birth date and gender.
            const differs = [
                parseDate(context.birthDate) && context.birthDate !== iin.info.birthDate && 'birth date',
                /^(0|1)$/.test(context.gender) && String(context.gender) !== iin.info.gender && 'gender'
            ].filter(Boolean);
            return differs.length ? { level: 'warning', message: 'Does not match ' + differs.join(' and ') } : null;
        }
        if (fieldName === 'gender') return /^(0|1)$/.test(value) ? null : error('Choose gender');
        if (fieldName === 'documentType') return /^(passport|identity)$/.test(value) ? null : error('Choose passport or identity card');
        if (fieldName === 'nationality') return /^[A-Z]{2,3}$/.test(value) ? null : error('Use a 2-3 letter country code');
        if (fieldName === 'email') return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? null : error('Invalid email');
        if (fieldName === 'phone') return /^\+?\d{10,15}$/.test(value.replace(/[\s()-]/g, '')) ? null : error('Invalid phone');
        return null;
    }

    function validatePassportData(data) {
        const required = ['surname', 'name', 'number', 'birthDate', 'validDate', 'gender'];
        const results = [...required, 'issueDate', 'iin', 'nationality', 'documentType', 'email', 'phone'].map(field => {
            const result = validateField(field, data[field], { ...data, required: required.includes(field) });
            return result && { ...result, message: field + ': ' + result.message };
        }).filter(Boolean);
        return { isValid: !results.some(result => result.level === 'error'), warnings: results.map(result => result.message) };
    }

    function parse(text) {
        const errors = [];
        const warnings = [];
        const hasRecognizedMRZ = text.split('\n').some(function(line) {
            const normalized = line.trim().toUpperCase();
            return normalized.startsWith('P<') || isTD3Line(normalized) || isTD1Line(normalized);
        });

        const data = {
            number: '',
            surname: '',
            name: '',
            birthDate: '',
            issueDate: '',
            validDate: '',
            iin: '',
            authority: '',
            gender: '',
            pserie: '',
            documentType: '',
            nationality: parseNationality(text),
            requiresReview: true,
            isValid: true,
            errors: [],
            warnings: []
        };

        if (/УДОСТОВЕРЕНИЕ\s+ЛИЧНОСТИ|IDENTITY\s+CARD|ЖЕКЕ\s+КУӘЛІК/i.test(text)) data.documentType = 'identity';
        else if (/PASSPORT|ПАСПОРТ|(?:^|\n)\s*P\s+[A-Z]{3}\b/i.test(text)) data.documentType = 'passport';

        const mrzData = parseMRZ(text);
        if (hasRecognizedMRZ && !mrzData) {
            errors.push('MRZ check digit validation failed');
            data.isValid = false;
        }
        if (mrzData) {
            data.requiresReview = !mrzData.documentType || !!mrzData.namesUncertain;
            data.surname = mrzData.surname || data.surname;
            data.name = mrzData.name || data.name;
            data.number = mrzData.number || data.number;
            data.documentType = mrzData.documentType || data.documentType;
            if (mrzData.nationality && !/^[A-Z]{2,3}$/.test(mrzData.nationality)) {
                data.nationality = data.nationality || mrzData.nationality;
                data.requiresReview = true;
                warnings.push('MRZ nationality requires manual verification');
            } else data.nationality = mrzData.nationality || data.nationality;
            if (mrzData.birthDate) data.birthDate = mrzData.birthDate;
            if (mrzData.validDate) data.validDate = mrzData.validDate;
            if (mrzData.gender) data.gender = mrzData.gender;
        }

        if (!data.surname || !data.name) {
            const printedNames = parsePrintedNames(text);
            if (!data.surname && printedNames.surname) data.surname = printedNames.surname;
            if (!data.name && printedNames.name) data.name = printedNames.name;
            const engWordRegex = /\b[A-Z]{3,}\b/g;
            const allWords = text.match(engWordRegex) || [];
            const filteredWords = allWords.filter(w => !BLACKLIST_WORDS.includes(w) && w !== data.nationality && w.length > 2);
            
            if (!data.surname && filteredWords.length > 0) data.surname = filteredWords[0];
            if (!data.name && filteredWords.length > 1) data.name = filteredWords[1];
            
            if (!data.surname) warnings.push('Surname not found');
            if (!data.name) warnings.push('Given name not found');
        }
        for (const field of ['surname', 'name']) {
            if (data.requiresReview && BLACKLIST_WORDS.includes(data[field])) {
                data[field] = '';
                data.requiresReview = true;
            }
        }
        if (data.requiresReview) warnings.push('Names require manual verification');

        if (!data.number) {
            data.number = parsePassportNumber(text, data.documentType);
        }
        if (!data.number) {
            errors.push('Passport number not found');
            data.isValid = false;
        }

        const mrzIIN = mrzData && mrzData.iin || '';
        const printedText = text.split('\n').filter(line => !/^(?:[A-Z0-9<]{30}|[A-Z0-9<]{44})$/i.test(line.trim())).join('\n');
        data.iin = mrzIIN || parseIIN(printedText);
        if (data.iin) {
            if (!validateIINFull(data.iin).valid) {
                warnings.push('IIN checksum validation failed');
            }
            
            const iinData = extractFromIIN(data.iin);
            if (iinData) {
                if (!data.birthDate) data.birthDate = iinData.birthDate;
                if (!data.gender) data.gender = iinData.gender;
            }
        } else {
            warnings.push('IIN not found');
        }

        const textDates = parseDates(text, data);
        if (!data.birthDate) data.birthDate = textDates.birthDate;
        if (!data.issueDate) data.issueDate = textDates.issueDate;
        if (!data.validDate) data.validDate = textDates.validDate;

        if (!data.gender) {
            data.gender = parseGender(text);
        }

        data.authority = parseAuthority(text);

        const validation = validatePassportData(data);
        validation.warnings.forEach(function(warning) {
            if (!warnings.includes(warning)) warnings.push(warning);
        });
        data.isValid = data.isValid && validation.isValid;
        if (validateField('iin', data.iin, data)?.level === 'warning') data.requiresReview = true;
        if (!data.birthDate) errors.push('Birth date not found');
        if (!data.validDate) errors.push('Passport expiry date not found');

        data.errors = errors;
        data.warnings = warnings;

        return data;
    }

    const COUNTRY_RULES = {
        'TR': { months: 6, name: 'Turkey' },
        'EG': { months: 6, name: 'Egypt' },
        'AE': { months: 6, name: 'UAE' },
        'TH': { months: 6, name: 'Thailand' },
        'VN': { months: 6, name: 'Vietnam' },
        'CN': { months: 6, name: 'China' },
        'IN': { months: 6, name: 'India' },
        'ID': { months: 6, name: 'Indonesia' },
        'MY': { months: 6, name: 'Malaysia' },
        'MV': { months: 6, name: 'Maldives' },
        'GR': { months: 3, name: 'Greece' },
        'ES': { months: 3, name: 'Spain' },
        'IT': { months: 3, name: 'Italy' },
        'CY': { months: 3, name: 'Cyprus' },
        'PT': { months: 3, name: 'Portugal' },
        'HR': { months: 3, name: 'Croatia' },
        'BG': { months: 3, name: 'Bulgaria' },
        'GE': { months: 0, name: 'Georgia' },
        'KZ': { months: 0, name: 'Kazakhstan' },
        'RU': { months: 0, name: 'Russia' },
        'UZ': { months: 3, name: 'Uzbekistan' },
        'KG': { months: 3, name: 'Kyrgyzstan' },
        'AZ': { months: 3, name: 'Azerbaijan' },
        'AM': { months: 3, name: 'Armenia' }
    };

    function validatePassportExpiry(validDate, countryCode) {
        if (!validDate) return { valid: false, message: 'No expiry date' };

        const expiryDate = parseDate(validDate);
        if (!expiryDate) return { valid: false, message: 'Invalid date format' };
        const now = new Date();
        now.setHours(0, 0, 0, 0);
        const monthsValid = (expiryDate - now) / (1000 * 60 * 60 * 24 * 30);

        if (monthsValid < 0) return { valid: false, message: 'PASSPORT EXPIRED' };

        const rule = COUNTRY_RULES[countryCode ? countryCode.toUpperCase() : ''];
        if (!rule) return { valid: true, monthsValid: Math.floor(monthsValid), message: 'OK (no country rule)' };

        if (rule.months > 0 && monthsValid < rule.months) {
            return {
                valid: false,
                monthsValid: Math.floor(monthsValid),
                message: 'Passport expires in ' + Math.floor(monthsValid) + ' months, but ' + rule.name + ' requires ' + rule.months + ' months'
            };
        }

        return { valid: true, monthsValid: Math.floor(monthsValid), message: 'OK for ' + rule.name };
    }

    return {
        parse,
        validateIIN,
        validateIINFull,
        extractFromIIN,
        parseMRZ,
        parseDate,
        validateField,
        validatePassportData,
        validatePassportExpiry,
        COUNTRY_RULES
    };
})();

if (typeof self !== 'undefined') {
    self.PassportParser = PassportParser;
}
}
