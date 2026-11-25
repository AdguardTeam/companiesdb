import {
    loadSource,
    parseSelector,
    readSource,
    sourceExists,
// eslint-disable-next-line import/extensions, import/no-unresolved
} from './source-files.mjs';

const TRACKERS_FILE = 'source/whotracksme.json';
const COMPANIES_FILE = 'source/whotracksme_companies.json';
const TRACKERS_OVERRIDES_FILE = 'source/trackers.json';
const COMPANIES_OVERRIDES_FILE = 'source/companies.json';
const MAX_REPORTED_ERRORS = 100;
const USAGE = 'Usage: node scripts/check-data.mjs [--staged | --rev <sha>]';

/**
 * Checks that a value is a non-null, non-array object.
 *
 * @param {any} value Value to check.
 * @returns {boolean} True for a plain object.
 */
function isObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Checks that a value is a string or null.
 *
 * @param {any} value Value to check.
 * @returns {boolean} True for a string or null.
 */
function isNullableString(value) {
    return typeof value === 'string' || value === null;
}

/**
 * Checks an own property of an object.
 *
 * @param {object} object Object to check.
 * @param {string} key Property name.
 * @returns {boolean} True when the object has the property.
 */
function hasOwn(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key);
}

/**
 * Loads one section of a manual override file when the file exists.
 *
 * The whotracks.me files are merged with the manually maintained files before
 * the build, so the references must be checked against the merged data.
 *
 * @param {string} cwd Working directory.
 * @param {string} relativePath Repository-relative file path.
 * @param {string} section Section name.
 * @param {object} selector Source selector.
 * @returns {object} Override records or an empty object.
 */
function loadOverrideSection(cwd, relativePath, section, selector) {
    if (!sourceExists(cwd, relativePath, selector)) {
        return {};
    }

    const { data } = loadSource(cwd, relativePath, selector);

    if (!isObject(data) || !isObject(data[section])) {
        return {};
    }

    return data[section];
}

/**
 * Collects structural and reference errors for the whotracksme trackers file.
 *
 * @param {any} data Parsed trackers file.
 * @param {any} companiesData Parsed companies file.
 * @param {object} trackerOverrides Manual tracker overrides.
 * @param {object} categoryOverrides Manual category overrides.
 * @param {object} companyOverrides Manual company overrides.
 * @returns {string[]} Error messages.
 */
function checkTrackersData(
    data,
    companiesData,
    trackerOverrides,
    categoryOverrides,
    companyOverrides,
) {
    if (!isObject(data)) {
        return ['File must be a JSON object'];
    }

    const errors = [];

    if (typeof data.timeUpdated !== 'string') {
        errors.push('"timeUpdated" must be a string');
    }

    const rawCategories = isObject(data.categories) ? data.categories : undefined;
    const rawCategoriesValid = isObject(rawCategories) && Object.keys(rawCategories).length > 0;

    if (!rawCategoriesValid) {
        errors.push('"categories" must be a non-empty object');
    }

    const mergedCategories = {
        ...(isObject(rawCategories) ? rawCategories : {}),
        ...categoryOverrides,
    };
    const hasMergedCategories = Object.keys(mergedCategories).length > 0;

    const { trackers } = data;
    const trackersValid = isObject(trackers);
    const rawCompanies = isObject(companiesData) ? companiesData.companies : undefined;
    const companies = {
        ...(isObject(rawCompanies) ? rawCompanies : {}),
        ...companyOverrides,
    };
    const companiesValid = isObject(rawCompanies) || Object.keys(companyOverrides).length > 0;

    let effectiveTrackers;

    if (!trackersValid) {
        errors.push('"trackers" must be an object');
    } else {
        effectiveTrackers = { ...trackers, ...trackerOverrides };

        Object.entries(trackers).forEach(([id, tracker]) => {
            if (!isObject(tracker)) {
                errors.push(`tracker "${id}" must be an object`);
                return;
            }

            if (typeof tracker.name !== 'string') {
                errors.push(`tracker "${id}" must have a string "name"`);
            }

            if (typeof tracker.categoryId !== 'number') {
                errors.push(`tracker "${id}" must have a numeric "categoryId"`);
            } else if (hasMergedCategories
                && !hasOwn(mergedCategories, String(tracker.categoryId))) {
                errors.push(`tracker "${id}" has unknown category id ${tracker.categoryId}`);
            }

            if (!isNullableString(tracker.url)) {
                errors.push(`tracker "${id}" must have a string or null "url"`);
            }

            if (!isNullableString(tracker.companyId)) {
                errors.push(`tracker "${id}" must have a string or null "companyId"`);
            } else if (!hasOwn(trackerOverrides, id)
                && tracker.companyId !== null
                && companiesValid
                && !hasOwn(companies, tracker.companyId)) {
                errors.push(`tracker "${id}" references unknown company "${tracker.companyId}"`);
            }
        });
    }

    if (!isObject(data.trackerDomains)) {
        errors.push('"trackerDomains" must be an object');
    } else if (trackersValid) {
        Object.entries(data.trackerDomains).forEach(([domain, trackerId]) => {
            if (typeof trackerId !== 'string' || !hasOwn(effectiveTrackers, trackerId)) {
                errors.push(`domain "${domain}" references unknown tracker "${trackerId}"`);
            }
        });
    }

    return errors;
}

/**
 * Collects structural errors for the whotracksme companies file.
 *
 * @param {any} data Parsed companies file.
 * @returns {string[]} Error messages.
 */
function checkCompaniesData(data) {
    if (!isObject(data)) {
        return ['File must be a JSON object'];
    }

    const errors = [];

    if (typeof data.timeUpdated !== 'string') {
        errors.push('"timeUpdated" must be a string');
    }

    if (!isObject(data.companies)) {
        errors.push('"companies" must be an object');
        return errors;
    }

    Object.entries(data.companies).forEach(([id, company]) => {
        if (!isObject(company)) {
            errors.push(`company "${id}" must be an object`);
            return;
        }

        if (typeof company.name !== 'string') {
            errors.push(`company "${id}" must have a string "name"`);
        }

        if (!isNullableString(company.websiteUrl)) {
            errors.push(`company "${id}" must have a string or null "websiteUrl"`);
        }

        if (!isNullableString(company.description)) {
            errors.push(`company "${id}" must have a string or null "description"`);
        }
    });

    return errors;
}

/**
 * Prints error sections for the files that have errors.
 *
 * @param {Array<{file: string, errors: string[]}>} reports Error reports.
 * @returns {boolean} True when at least one error was printed.
 */
function printErrors(reports) {
    const sections = [];

    reports.forEach((report) => {
        if (report.errors.length === 0) {
            return;
        }

        const lines = [`Data errors found: ${report.file}`];

        report.errors.slice(0, MAX_REPORTED_ERRORS).forEach((error) => {
            lines.push(`  ${error}`);
        });

        if (report.errors.length > MAX_REPORTED_ERRORS) {
            lines.push(`  ... and ${report.errors.length - MAX_REPORTED_ERRORS} more`);
        }

        sections.push(lines.join('\n'));
    });

    if (sections.length === 0) {
        return false;
    }

    process.stderr.write(`${sections.join('\n\n')}\n`);

    return true;
}

/**
 * Collects warnings for whotracksme files that differ from HEAD.
 *
 * The warning is only reported for the working tree and the index, because
 * a revision is checked as a whole by the pre-push hook.
 *
 * @param {string} cwd Working directory.
 * @param {Array<{file: string, text: string}>} files Loaded files.
 * @param {object} selector Source selector.
 * @returns {string[]} Warning lines.
 */
function collectHeadWarnings(cwd, files, selector) {
    if (selector.kind === 'rev') {
        return [];
    }

    const warnings = [];

    files.forEach((file) => {
        let headText;

        try {
            headText = readSource(cwd, file.file, { kind: 'rev', sha: 'HEAD' });
        } catch (error) {
            return;
        }

        if (headText !== file.text) {
            warnings.push([
                `Warning: ${file.file} differs from HEAD.`,
                'The file is fetched from whotracks.me. Review the change.',
            ].join(' '));
        }
    });

    return warnings;
}

/**
 * Runs the CLI.
 *
 * @returns {number} Process exit code.
 */
function main() {
    const parsed = parseSelector(process.argv.slice(2));

    if (parsed.error) {
        process.stderr.write(`${parsed.error}\n${USAGE}\n`);
        return 2;
    }

    if (parsed.remaining.length > 0) {
        process.stderr.write(`${USAGE}\n`);
        return 2;
    }

    let trackersFile;
    let companiesFile;
    let trackerOverrides;
    let categoryOverrides;
    let companyOverrides;

    try {
        trackersFile = loadSource(process.cwd(), TRACKERS_FILE, parsed.selector);
        companiesFile = loadSource(process.cwd(), COMPANIES_FILE, parsed.selector);
        trackerOverrides = loadOverrideSection(
            process.cwd(),
            TRACKERS_OVERRIDES_FILE,
            'trackers',
            parsed.selector,
        );
        categoryOverrides = loadOverrideSection(
            process.cwd(),
            TRACKERS_OVERRIDES_FILE,
            'categories',
            parsed.selector,
        );
        companyOverrides = loadOverrideSection(
            process.cwd(),
            COMPANIES_OVERRIDES_FILE,
            'companies',
            parsed.selector,
        );
    } catch (error) {
        process.stderr.write(`${error.message}\n`);
        return 2;
    }

    const reports = [
        {
            file: TRACKERS_FILE,
            errors: checkTrackersData(
                trackersFile.data,
                companiesFile.data,
                trackerOverrides,
                categoryOverrides,
                companyOverrides,
            ),
        },
        {
            file: COMPANIES_FILE,
            errors: checkCompaniesData(companiesFile.data),
        },
    ];

    const warnings = collectHeadWarnings(process.cwd(), [
        {
            file: TRACKERS_FILE,
            text: trackersFile.text,
        },
        {
            file: COMPANIES_FILE,
            text: companiesFile.text,
        },
    ], parsed.selector);

    warnings.forEach((warning) => {
        process.stderr.write(`${warning}\n`);
    });

    if (printErrors(reports)) {
        return 1;
    }

    return 0;
}

process.exitCode = main();
