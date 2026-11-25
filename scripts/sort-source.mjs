import fs from 'node:fs';
import path from 'node:path';
// eslint-disable-next-line import/extensions, import/no-unresolved
import { loadSource, parseSelector } from './source-files.mjs';

const MAX_REPORTED_IDS = 100;
const MAX_ANNOTATIONS = 10;
const USAGE = 'Usage: node scripts/sort-source.mjs <--check|--apply> [--staged | --rev <sha>]';

/**
 * Describes the source files that need sorting.
 * Each file can have one or more sections with the same sorting behavior.
 */
const RULES = [
    {
        file: 'source/companies.json',
        sections: [
            {
                select: (data) => data.companies,
                sortBy: 'key',
                assign: (data, sorted) => ({ ...data, companies: sorted }),
            },
        ],
    },
    {
        file: 'source/trackers.json',
        sections: [
            {
                select: (data) => data.trackers,
                sortBy: 'key',
                assign: (data, sorted) => ({ ...data, trackers: sorted }),
            },
            {
                select: (data) => data.trackerDomains,
                sortBy: 'value',
                assign: (data, sorted) => ({ ...data, trackerDomains: sorted }),
            },
        ],
    },
    {
        file: 'source/vpn_services.json',
        sections: [
            {
                select: (data) => data,
                sortBy: 'id',
                idKey: 'service_id',
                checkDuplicates: true,
                assign: (data, sorted) => sorted,
            },
        ],
    },
];

/**
 * Compares two values in byte order.
 *
 * @param {string} a First value.
 * @param {string} b Second value.
 * @returns {number} Negative, zero, or positive number.
 */
function compareValues(a, b) {
    if (a < b) {
        return -1;
    }

    if (a > b) {
        return 1;
    }

    return 0;
}

/**
 * Returns a sorted copy of one section.
 *
 * @param {object} section Section description.
 * @param {object|Array} value Section value.
 * @returns {object|Array} Sorted copy.
 */
function sortSection(section, value) {
    if (Array.isArray(value)) {
        return [...value].sort((a, b) => compareValues(a[section.idKey], b[section.idKey]));
    }

    const entries = Object.entries(value).sort(([aKey, aValue], [bKey, bValue]) => {
        const a = section.sortBy === 'key' ? aKey : aValue;
        const b = section.sortBy === 'key' ? bKey : bValue;

        return compareValues(a, b);
    });

    return Object.fromEntries(entries);
}

/**
 * Finds entries that break the sort order.
 *
 * @param {object} section Section description.
 * @param {object|Array} value Section value.
 * @returns {Array<{id: string, needle: string}>} Out-of-order entries.
 */
function collectOrderErrors(section, value) {
    const errors = [];

    if (Array.isArray(value)) {
        let previous;

        value.forEach((item) => {
            const id = item[section.idKey];

            if (previous !== undefined && id < previous) {
                errors.push({
                    id,
                    needle: `"${section.idKey}": "${id}"`,
                });
            }

            previous = id;
        });

        return errors;
    }

    let previous;

    Object.entries(value).forEach(([key, item]) => {
        const current = section.sortBy === 'key' ? key : item;

        if (previous !== undefined && current < previous) {
            errors.push({
                id: key,
                needle: `"${key}":`,
            });
        }

        previous = current;
    });

    return errors;
}

/**
 * Finds duplicate ids in an array section.
 *
 * @param {object} section Section description.
 * @param {Array} value Section value.
 * @returns {string[]} Duplicate ids.
 */
function collectDuplicateIds(section, value) {
    const counts = new Map();

    value.forEach((item) => {
        const id = item[section.idKey];
        counts.set(id, (counts.get(id) || 0) + 1);
    });

    return Array.from(counts)
        .filter(([, count]) => count > 1)
        .map(([id]) => id);
}

/**
 * Reads and parses one source file.
 *
 * @param {string} cwd Working directory.
 * @param {object} rule File rule.
 * @param {object} selector Source selector.
 * @returns {object} Loaded file.
 */
function loadFile(cwd, rule, selector) {
    const { text, data } = loadSource(cwd, rule.file, selector);

    return {
        rule,
        filePath: path.join(cwd, rule.file),
        text,
        data,
    };
}

/**
 * Sorts all sections and writes the changed files.
 *
 * @param {Array<object>} files Loaded files.
 */
function applyChanges(files) {
    files.forEach((file) => {
        let { data } = file;

        file.rule.sections.forEach((section) => {
            const value = section.select(data);
            const sorted = sortSection(section, value);

            data = section.assign(data, sorted);
        });

        const text = `${JSON.stringify(data, null, 4)}\n`;

        if (text !== file.text) {
            try {
                fs.writeFileSync(file.filePath, text, 'utf8');
            } catch (error) {
                throw new Error(`Cannot write ${file.rule.file}: ${error.message}`);
            }
        }
    });
}

/**
 * Gets a 1-based line number for a text fragment.
 *
 * @param {string} text File text.
 * @param {string} needle Text fragment.
 * @returns {number|null} Line number or null.
 */
function findLine(text, needle) {
    const index = text.indexOf(needle);

    if (index === -1) {
        return null;
    }

    let line = 1;

    for (let i = 0; i < index; i += 1) {
        if (text[i] === '\n') {
            line += 1;
        }
    }

    return line;
}

/**
 * Prints GitHub Actions annotations for the first errors.
 *
 * @param {Array<object>} orderReports Order error reports.
 * @param {Array<object>} duplicateReports Duplicate reports.
 * @param {Array<object>} formatReports Format error reports.
 */
function printAnnotations(orderReports, duplicateReports, formatReports) {
    const annotations = [];

    const addAnnotation = (text) => {
        if (annotations.length < MAX_ANNOTATIONS) {
            annotations.push(text);
        }
    };

    orderReports.forEach((report) => {
        report.entries.forEach((entry) => {
            const line = findLine(report.text, entry.needle);
            const linePart = line === null ? '' : `,line=${line}`;

            addAnnotation(`::error file=${report.file}${linePart}::"${entry.id}" is out of order`);
        });
    });

    duplicateReports.forEach((report) => {
        report.ids.forEach((id) => {
            const line = findLine(report.text, `"${report.idKey}": "${id}"`);
            const linePart = line === null ? '' : `,line=${line}`;

            addAnnotation(`::error file=${report.file}${linePart}::Duplicate ${report.idKey} "${id}". Review manually.`);
        });
    });

    formatReports.forEach((report) => {
        addAnnotation(`::error file=${report.file}::Formatting differs. Run yarn sort:apply.`);
    });

    annotations.forEach((annotation) => {
        process.stdout.write(`${annotation}\n`);
    });
}

/**
 * Prints the human-readable check summary.
 *
 * @param {Array<object>} orderReports Order error reports.
 * @param {Array<object>} duplicateReports Duplicate reports.
 * @param {Array<object>} formatReports Format error reports.
 */
function printSummary(orderReports, duplicateReports, formatReports) {
    const sections = [];

    orderReports.forEach((report) => {
        const lines = [`Sorting errors found: ${report.file}`];

        report.entries.slice(0, MAX_REPORTED_IDS).forEach((entry) => {
            lines.push(`  ${entry.id}`);
        });

        if (report.entries.length > MAX_REPORTED_IDS) {
            lines.push(`  ... and ${report.entries.length - MAX_REPORTED_IDS} more`);
        }

        sections.push(lines.join('\n'));
    });

    duplicateReports.forEach((report) => {
        const lines = [`Duplicate ${report.idKey}: ${report.file}`];

        report.ids.forEach((id) => {
            lines.push(`  ${id}`);
        });

        lines.push('  Review manually.');
        sections.push(lines.join('\n'));
    });

    formatReports.forEach((report) => {
        sections.push(`Formatting differs: ${report.file}`);
    });

    if (orderReports.length > 0 || formatReports.length > 0) {
        sections.push('Run `yarn sort:apply` to fix the files, then stage the changes.');
    }

    if (sections.length > 0) {
        process.stderr.write(`${sections.join('\n\n')}\n`);
    }
}

/**
 * Checks order, duplicates, and formatting.
 *
 * @param {Array<object>} files Loaded files.
 * @returns {number} Process exit code.
 */
function checkFiles(files) {
    const orderReports = [];
    const duplicateReports = [];
    const formatReports = [];

    files.forEach((file) => {
        const entries = [];

        file.rule.sections.forEach((section) => {
            entries.push(...collectOrderErrors(section, section.select(file.data)));
        });

        if (entries.length > 0) {
            orderReports.push({
                file: file.rule.file,
                text: file.text,
                entries,
            });
        }

        file.rule.sections.forEach((section) => {
            if (!section.checkDuplicates) {
                return;
            }

            const ids = collectDuplicateIds(section, section.select(file.data));

            if (ids.length > 0) {
                duplicateReports.push({
                    file: file.rule.file,
                    text: file.text,
                    idKey: section.idKey,
                    ids,
                });
            }
        });

        const expected = `${JSON.stringify(file.data, null, 4)}\n`;

        if (expected !== file.text) {
            formatReports.push({
                file: file.rule.file,
            });
        }
    });

    if (process.env.GITHUB_ACTIONS === 'true') {
        printAnnotations(orderReports, duplicateReports, formatReports);
    }

    printSummary(orderReports, duplicateReports, formatReports);

    if (orderReports.length > 0 || duplicateReports.length > 0 || formatReports.length > 0) {
        return 1;
    }

    return 0;
}

/**
 * Reads the CLI mode.
 *
 * @param {string[]} args Command line arguments.
 * @returns {string|null} Mode or null when the arguments are invalid.
 */
function parseMode(args) {
    const hasCheck = args.includes('--check');
    const hasApply = args.includes('--apply');

    if (args.length !== 1 || hasCheck === hasApply) {
        return null;
    }

    return hasCheck ? 'check' : 'apply';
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

    const mode = parseMode(parsed.remaining);

    if (mode === null) {
        process.stderr.write(`${USAGE}\n`);
        return 2;
    }

    if (mode === 'apply' && parsed.selector.kind !== 'worktree') {
        process.stderr.write(`--apply works only with the working tree.\n${USAGE}\n`);
        return 2;
    }

    let files;

    try {
        files = RULES.map((rule) => loadFile(process.cwd(), rule, parsed.selector));
    } catch (error) {
        process.stderr.write(`${error.message}\n`);
        return 2;
    }

    if (mode === 'apply') {
        try {
            applyChanges(files);
        } catch (error) {
            process.stderr.write(`${error.message}\n`);
            return 2;
        }

        return 0;
    }

    return checkFiles(files);
}

process.exitCode = main();
