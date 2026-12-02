import {
    findLine,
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
const MAX_ANNOTATIONS = 10;
const ANNOTATED_FILES = [TRACKERS_OVERRIDES_FILE, COMPANIES_OVERRIDES_FILE];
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
 * Creates one report entry.
 *
 * The kind and the id are used to locate the record in the manual override
 * files for GitHub annotations. The type separates raw schema errors, which
 * always fail the build, from reference errors, which become warnings for
 * overridden records.
 *
 * @param {'schema'|'reference'} type Error type.
 * @param {string|null} kind Record kind: tracker, company, or domain.
 * @param {string|null} id Record id.
 * @param {string} message Error message.
 * @returns {{type: string, kind: string|null, id: string|null, message: string}} Report entry.
 */
function createError(type, kind, id, message) {
    return {
        type, kind, id, message,
    };
}

/**
 * Loads one source file when it exists.
 *
 * Manual override files are optional, so a missing file is not an error. It is
 * used by temporary fixtures and by repositories without manual overrides.
 *
 * @param {string} cwd Working directory.
 * @param {string} relativePath Repository-relative file path.
 * @param {object} selector Source selector.
 * @returns {{text: string, data: any}|null} Loaded file or null.
 */
function loadOptional(cwd, relativePath, selector) {
    if (!sourceExists(cwd, relativePath, selector)) {
        return null;
    }

    return loadSource(cwd, relativePath, selector);
}

/**
 * Extracts one object section, falling back to an empty object.
 *
 * Shape errors are reported separately, so the merge can always continue.
 *
 * @param {any} data Parsed file data.
 * @param {string} section Section name.
 * @returns {object} Section records or an empty object.
 */
function getDataSection(data, section) {
    if (!isObject(data) || !isObject(data[section])) {
        return {};
    }

    return data[section];
}

/**
 * Merges a raw whotracks.me section with the manual overrides.
 *
 * The build merges whole records by key, so an override fully replaces the
 * whotracks.me record. The origin map keeps the defining file of each record
 * for error attribution.
 *
 * @param {object} rawSection Raw whotracks.me records.
 * @param {object} overrideSection Manual override records.
 * @param {string} rawFile Raw file path.
 * @param {string} overrideFile Override file path.
 * @returns {{merged: object, origins: object}} Merged records and their files.
 */
function mergeSections(rawSection, overrideSection, rawFile, overrideFile) {
    const origins = {};

    Object.keys(rawSection).forEach((id) => {
        origins[id] = rawFile;
    });

    Object.keys(overrideSection).forEach((id) => {
        origins[id] = overrideFile;
    });

    return {
        merged: { ...rawSection, ...overrideSection },
        origins,
    };
}

/**
 * Collects structural errors for the whotracksme trackers file.
 *
 * @param {any} data Parsed trackers file.
 * @returns {Array<object>} Error entries.
 */
function checkRawTrackersStructure(data) {
    if (!isObject(data)) {
        return [createError('schema', null, null, 'File must be a JSON object')];
    }

    const errors = [];

    if (typeof data.timeUpdated !== 'string') {
        errors.push(createError('schema', null, null, '"timeUpdated" must be a string'));
    }

    if (!isObject(data.categories) || Object.keys(data.categories).length === 0) {
        errors.push(createError('schema', null, null, '"categories" must be a non-empty object'));
    }

    if (!isObject(data.trackers)) {
        errors.push(createError('schema', null, null, '"trackers" must be an object'));
    }

    if (!isObject(data.trackerDomains)) {
        errors.push(createError('schema', null, null, '"trackerDomains" must be an object'));
    }

    return errors;
}

/**
 * Collects structural errors for the whotracksme companies file.
 *
 * @param {any} data Parsed companies file.
 * @returns {Array<object>} Error entries.
 */
function checkRawCompaniesStructure(data) {
    if (!isObject(data)) {
        return [createError('schema', null, null, 'File must be a JSON object')];
    }

    const errors = [];

    if (typeof data.timeUpdated !== 'string') {
        errors.push(createError('schema', null, null, '"timeUpdated" must be a string'));
    }

    if (!isObject(data.companies)) {
        errors.push(createError('schema', null, null, '"companies" must be an object'));
    }

    return errors;
}

/**
 * Collects field and reference errors for one tracker.
 *
 * Reference checks are skipped when the raw section that defines the
 * referenced ids is unusable: the build fails on that section before merging.
 *
 * @param {string} id Tracker id.
 * @param {any} tracker Tracker record.
 * @param {object} categories Merged categories.
 * @param {object} companies Merged companies.
 * @param {object} options Reference check flags.
 * @param {boolean} options.checkCategoryReferences Check category membership.
 * @param {boolean} options.checkCompanyReferences Check company membership.
 * @returns {Array<object>} Error entries.
 */
function collectTrackerErrors(id, tracker, categories, companies, {
    checkCategoryReferences = true,
    checkCompanyReferences = true,
} = {}) {
    if (!isObject(tracker)) {
        return [createError('schema', 'tracker', id, `tracker "${id}" must be an object`)];
    }

    const errors = [];
    const addSchema = (message) => {
        errors.push(createError('schema', 'tracker', id, message));
    };
    const addReference = (message) => {
        errors.push(createError('reference', 'tracker', id, message));
    };

    if (typeof tracker.name !== 'string') {
        addSchema(`tracker "${id}" must have a string "name"`);
    }

    if (typeof tracker.categoryId !== 'number') {
        addSchema(`tracker "${id}" must have a numeric "categoryId"`);
    } else if (checkCategoryReferences && !hasOwn(categories, String(tracker.categoryId))) {
        addReference(`tracker "${id}" has unknown category id ${tracker.categoryId}`);
    }

    if (!isNullableString(tracker.url)) {
        addSchema(`tracker "${id}" must have a string or null "url"`);
    }

    if (!isNullableString(tracker.companyId)) {
        addSchema(`tracker "${id}" must have a string or null "companyId"`);
    } else if (checkCompanyReferences
        && tracker.companyId !== null
        && !hasOwn(companies, tracker.companyId)) {
        addReference(`tracker "${id}" references unknown company "${tracker.companyId}"`);
    }

    return errors;
}

/**
 * Collects schema and reference errors for one tracker domain.
 *
 * @param {string} domain Domain name.
 * @param {any} trackerId Referenced tracker id.
 * @param {object} trackers Merged trackers.
 * @param {object} options Reference check flags.
 * @param {boolean} options.checkTrackerReferences Check tracker membership.
 * @returns {Array<object>} Error entries.
 */
function collectDomainErrors(domain, trackerId, trackers, {
    checkTrackerReferences = true,
} = {}) {
    if (typeof trackerId !== 'string') {
        return [createError(
            'schema',
            'domain',
            domain,
            `domain "${domain}" must reference a tracker id string`,
        )];
    }

    if (!checkTrackerReferences || hasOwn(trackers, trackerId)) {
        return [];
    }

    return [createError(
        'reference',
        'domain',
        domain,
        `domain "${domain}" references unknown tracker "${trackerId}"`,
    )];
}

/**
 * Collects field errors for one company.
 *
 * @param {string} id Company id.
 * @param {any} company Company record.
 * @returns {Array<object>} Error entries.
 */
function collectCompanyErrors(id, company) {
    if (!isObject(company)) {
        return [createError('schema', 'company', id, `company "${id}" must be an object`)];
    }

    const errors = [];
    const add = (message) => {
        errors.push(createError('schema', 'company', id, message));
    };

    if (typeof company.name !== 'string') {
        add(`company "${id}" must have a string "name"`);
    }

    if (!isNullableString(company.websiteUrl)) {
        add(`company "${id}" must have a string or null "websiteUrl"`);
    }

    if (!isNullableString(company.description)) {
        add(`company "${id}" must have a string or null "description"`);
    }

    return errors;
}

/**
 * Collects errors for one category.
 *
 * @param {string} id Category id.
 * @param {any} name Category name.
 * @returns {Array<object>} Error entries.
 */
function collectCategoryErrors(id, name) {
    if (typeof name === 'string') {
        return [];
    }

    return [createError('schema', null, null, `category "${id}" must be a string`)];
}

/**
 * Splits raw record errors into blocking errors and warnings.
 *
 * The build parses whotracks.me files before merging, so a raw schema or type
 * error always blocks: an override cannot fix it. Raw reference errors only
 * block when the record is not overridden; otherwise the merged override is
 * validated instead and the raw error becomes a warning.
 *
 * @param {object} records Raw records.
 * @param {object} origins Defining file of each merged record.
 * @param {string} rawFile Raw file path.
 * @param {Function} collect Error collector for one record.
 * @returns {{errors: Array<object>, warnings: Array<object>}} Split errors.
 */
function classifyRecords(records, origins, rawFile, collect) {
    const errors = [];
    const warnings = [];

    Object.entries(records).forEach(([id, record]) => {
        const messages = collect(id, record);
        const overridden = origins[id] !== rawFile;

        messages.forEach((message) => {
            if (overridden && message.type === 'reference') {
                warnings.push(message);
            } else {
                errors.push(message);
            }
        });
    });

    return { errors, warnings };
}

/**
 * Collects errors for the records defined by a manual override section.
 *
 * @param {object} records Override records.
 * @param {Function} collect Error collector for one record.
 * @returns {Array<object>} Error entries.
 */
function collectOverrideErrors(records, collect) {
    const errors = [];

    Object.entries(records).forEach(([id, record]) => {
        errors.push(...collect(id, record));
    });

    return errors;
}

/**
 * Validates the shape of one manual override file.
 *
 * @param {any} data Parsed override file.
 * @param {string[]} sections Sections that must be objects.
 * @returns {Array<object>} Error entries.
 */
function checkOverridesShape(data, sections) {
    if (!isObject(data)) {
        return [createError('schema', null, null, 'File must be a JSON object')];
    }

    const errors = [];

    if (typeof data.timeUpdated !== 'string') {
        errors.push(createError('schema', null, null, '"timeUpdated" must be a string'));
    }

    sections.forEach((section) => {
        if (!isObject(data[section])) {
            errors.push(createError('schema', null, null, `"${section}" must be an object`));
        }
    });

    return errors;
}

/**
 * Prints error sections for the files that have errors.
 *
 * @param {Array<{file: string, errors: Array<object>}>} reports Error reports.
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
            lines.push(`  ${error.message}`);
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
 * Formats the warning about raw errors in overridden records.
 *
 * @param {string} file Raw file path.
 * @param {Array<object>} errors Error entries.
 * @returns {string} Warning section.
 */
function formatOverriddenWarning(file, errors) {
    const lines = [`Warning: ${file} has errors in overridden records`];

    errors.forEach((error) => {
        lines.push(`  ${error.message}`);
    });

    return lines.join('\n');
}

/**
 * Returns the text fragment that locates a record in an override file.
 *
 * @param {object} error Error entry.
 * @returns {string|null} Text fragment or null.
 */
function getAnnotationNeedle(error) {
    if (error.kind === 'domain') {
        return `"${error.id}": "`;
    }

    if (error.kind === 'tracker' || error.kind === 'company') {
        return `"${error.id}": {`;
    }

    return null;
}

/**
 * Prints GitHub Actions annotations for the override file errors.
 *
 * Only the manual override files are annotated: the whotracks.me files are
 * fetched from an external source and their errors are reported in the summary.
 *
 * @param {Array<{file: string, text: string, errors: Array<object>}>} reports Error reports.
 * @returns {void}
 */
function printAnnotations(reports) {
    const annotations = [];

    reports.forEach((report) => {
        if (!ANNOTATED_FILES.includes(report.file)) {
            return;
        }

        report.errors.forEach((error) => {
            if (annotations.length >= MAX_ANNOTATIONS) {
                return;
            }

            const needle = getAnnotationNeedle(error);
            const line = needle === null ? null : findLine(report.text, needle);
            const linePart = line === null ? '' : `,line=${line}`;

            annotations.push(`::error file=${report.file}${linePart}::${error.message}`);
        });
    });

    annotations.forEach((annotation) => {
        process.stdout.write(`${annotation}\n`);
    });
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

    const cwd = process.cwd();
    let trackersFile;
    let companiesFile;
    let trackersOverridesFile;
    let companiesOverridesFile;

    try {
        trackersFile = loadSource(cwd, TRACKERS_FILE, parsed.selector);
        companiesFile = loadSource(cwd, COMPANIES_FILE, parsed.selector);
        trackersOverridesFile = loadOptional(cwd, TRACKERS_OVERRIDES_FILE, parsed.selector);
        companiesOverridesFile = loadOptional(cwd, COMPANIES_OVERRIDES_FILE, parsed.selector);
    } catch (error) {
        process.stderr.write(`${error.message}\n`);
        return 2;
    }

    const rawCategories = getDataSection(trackersFile.data, 'categories');
    const rawTrackers = getDataSection(trackersFile.data, 'trackers');
    const rawDomains = getDataSection(trackersFile.data, 'trackerDomains');
    const rawCompanies = getDataSection(companiesFile.data, 'companies');

    const rawCategoriesUsable = isObject(trackersFile.data)
        && isObject(trackersFile.data.categories)
        && Object.keys(trackersFile.data.categories).length > 0;
    const rawTrackersUsable = isObject(trackersFile.data)
        && isObject(trackersFile.data.trackers);
    const rawCompaniesUsable = isObject(companiesFile.data)
        && isObject(companiesFile.data.companies);

    const overrideCategoriesUsable = !trackersOverridesFile
        || (isObject(trackersOverridesFile.data)
            && isObject(trackersOverridesFile.data.categories));
    const overrideTrackersUsable = !trackersOverridesFile
        || (isObject(trackersOverridesFile.data)
            && isObject(trackersOverridesFile.data.trackers));
    const overrideCompaniesUsable = !companiesOverridesFile
        || (isObject(companiesOverridesFile.data)
            && isObject(companiesOverridesFile.data.companies));

    const categoriesUsable = rawCategoriesUsable && overrideCategoriesUsable;
    const trackersUsable = rawTrackersUsable && overrideTrackersUsable;
    const companiesUsable = rawCompaniesUsable && overrideCompaniesUsable;

    const categoryOverrides = getDataSection(trackersOverridesFile?.data, 'categories');
    const trackerOverrides = getDataSection(trackersOverridesFile?.data, 'trackers');
    const domainOverrides = getDataSection(trackersOverridesFile?.data, 'trackerDomains');
    const companyOverrides = getDataSection(companiesOverridesFile?.data, 'companies');

    const categories = mergeSections(
        rawCategories,
        categoryOverrides,
        TRACKERS_FILE,
        TRACKERS_OVERRIDES_FILE,
    );
    const trackers = mergeSections(
        rawTrackers,
        trackerOverrides,
        TRACKERS_FILE,
        TRACKERS_OVERRIDES_FILE,
    );
    const domains = mergeSections(
        rawDomains,
        domainOverrides,
        TRACKERS_FILE,
        TRACKERS_OVERRIDES_FILE,
    );
    const companies = mergeSections(
        rawCompanies,
        companyOverrides,
        COMPANIES_FILE,
        COMPANIES_OVERRIDES_FILE,
    );

    const rawCategoryResults = classifyRecords(
        rawCategories,
        categories.origins,
        TRACKERS_FILE,
        collectCategoryErrors,
    );
    const rawTrackerResults = classifyRecords(
        rawTrackers,
        trackers.origins,
        TRACKERS_FILE,
        (id, tracker) => collectTrackerErrors(
            id,
            tracker,
            categories.merged,
            companies.merged,
            {
                checkCategoryReferences: categoriesUsable,
                checkCompanyReferences: companiesUsable,
            },
        ),
    );
    const rawDomainResults = classifyRecords(
        rawDomains,
        domains.origins,
        TRACKERS_FILE,
        (domain, trackerId) => collectDomainErrors(
            domain,
            trackerId,
            trackers.merged,
            { checkTrackerReferences: trackersUsable },
        ),
    );
    const rawCompanyResults = classifyRecords(
        rawCompanies,
        companies.origins,
        COMPANIES_FILE,
        collectCompanyErrors,
    );

    const reports = [
        {
            file: TRACKERS_FILE,
            text: trackersFile.text,
            errors: [
                ...checkRawTrackersStructure(trackersFile.data),
                ...rawCategoryResults.errors,
                ...rawTrackerResults.errors,
                ...rawDomainResults.errors,
            ],
        },
        {
            file: COMPANIES_FILE,
            text: companiesFile.text,
            errors: [
                ...checkRawCompaniesStructure(companiesFile.data),
                ...rawCompanyResults.errors,
            ],
        },
        {
            file: TRACKERS_OVERRIDES_FILE,
            text: trackersOverridesFile?.text || '',
            errors: [
                ...(trackersOverridesFile
                    ? checkOverridesShape(
                        trackersOverridesFile.data,
                        ['categories', 'trackers', 'trackerDomains'],
                    )
                    : []),
                ...collectOverrideErrors(
                    categoryOverrides,
                    collectCategoryErrors,
                ),
                ...collectOverrideErrors(
                    trackerOverrides,
                    (id, tracker) => collectTrackerErrors(
                        id,
                        tracker,
                        categories.merged,
                        companies.merged,
                        {
                            checkCategoryReferences: categoriesUsable,
                            checkCompanyReferences: companiesUsable,
                        },
                    ),
                ),
                ...collectOverrideErrors(
                    domainOverrides,
                    (domain, trackerId) => collectDomainErrors(
                        domain,
                        trackerId,
                        trackers.merged,
                        { checkTrackerReferences: trackersUsable },
                    ),
                ),
            ],
        },
        {
            file: COMPANIES_OVERRIDES_FILE,
            text: companiesOverridesFile?.text || '',
            errors: [
                ...(companiesOverridesFile
                    ? checkOverridesShape(companiesOverridesFile.data, ['companies'])
                    : []),
                ...collectOverrideErrors(companyOverrides, collectCompanyErrors),
            ],
        },
    ];

    const warnings = collectHeadWarnings(cwd, [
        {
            file: TRACKERS_FILE,
            text: trackersFile.text,
        },
        {
            file: COMPANIES_FILE,
            text: companiesFile.text,
        },
    ], parsed.selector);

    const trackersWarnings = [
        ...rawCategoryResults.warnings,
        ...rawTrackerResults.warnings,
        ...rawDomainResults.warnings,
    ];

    if (trackersWarnings.length > 0) {
        warnings.push(formatOverriddenWarning(TRACKERS_FILE, trackersWarnings));
    }

    if (rawCompanyResults.warnings.length > 0) {
        warnings.push(formatOverriddenWarning(
            COMPANIES_FILE,
            rawCompanyResults.warnings,
        ));
    }

    warnings.forEach((warning) => {
        process.stderr.write(`${warning}\n`);
    });

    if (process.env.GITHUB_ACTIONS === 'true') {
        printAnnotations(reports);
    }

    if (printErrors(reports)) {
        return 1;
    }

    return 0;
}

process.exitCode = main();
