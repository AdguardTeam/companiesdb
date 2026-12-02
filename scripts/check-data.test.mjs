import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(new URL('./check-data.mjs', import.meta.url));

const TRACKERS_DIFF_WARNING = [
    'Warning: source/whotracksme.json differs from HEAD.',
    'The file is fetched from whotracks.me. Review the change.',
].join(' ');

/**
 * Returns valid fixture data for both whotracks.me files.
 *
 * @returns {object} Fixture data by relative path.
 */
function fixtures() {
    return {
        'source/whotracksme.json': {
            timeUpdated: '2024-01-01',
            categories: {
                0: 'advertising',
                6: 'analytics',
            },
            trackers: {
                alpha_tracker: {
                    name: 'Alpha Tracker',
                    categoryId: 6,
                    url: 'https://example.com/',
                    companyId: 'alpha',
                },
                beta_tracker: {
                    name: 'Beta Tracker',
                    categoryId: 0,
                    url: null,
                    companyId: null,
                },
            },
            trackerDomains: {
                'alpha.example': 'alpha_tracker',
                'beta.example': 'beta_tracker',
            },
        },
        'source/whotracksme_companies.json': {
            timeUpdated: '2024-01-01',
            companies: {
                alpha: {
                    name: 'Alpha',
                    websiteUrl: 'https://example.com/',
                    description: 'Alpha description.',
                },
            },
        },
    };
}

/**
 * Writes JSON fixture data to a file.
 *
 * @param {string} directory Temporary directory.
 * @param {string} relativePath Relative file path.
 * @param {object} data JSON data.
 * @returns {void}
 */
function writeJson(directory, relativePath, data) {
    const filePath = path.join(directory, relativePath);
    fs.writeFileSync(filePath, `${JSON.stringify(data, null, 4)}\n`, 'utf8');
}

/**
 * Writes both fixture files.
 *
 * @param {string} directory Temporary directory.
 * @param {object} data Fixture data by relative path.
 * @returns {void}
 */
function writeFixtures(directory, data = fixtures()) {
    Object.entries(data).forEach(([relativePath, fixture]) => {
        writeJson(directory, relativePath, fixture);
    });
}

/**
 * Writes the manual override files.
 *
 * @param {string} directory Temporary directory.
 * @param {object} sections Override sections.
 * @param {object} sections.categories Tracker categories.
 * @param {object} sections.trackers Trackers.
 * @param {object} sections.trackerDomains Tracker domains.
 * @param {object} sections.companies Companies.
 * @returns {void}
 */
function writeOverrides(directory, {
    categories = {},
    trackers = {},
    trackerDomains = {},
    companies = {},
} = {}) {
    writeJson(directory, 'source/trackers.json', {
        timeUpdated: '2024-01-01',
        categories,
        trackers,
        trackerDomains,
    });
    writeJson(directory, 'source/companies.json', {
        timeUpdated: '2024-01-01',
        companies,
    });
}

/**
 * Runs the CLI in a temporary directory.
 *
 * @param {string} directory Temporary directory.
 * @param {string[]} args CLI arguments.
 * @param {object} env Extra environment variables.
 * @returns {object} Spawn result.
 */
function runCli(directory, args, env = {}) {
    return spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
        cwd: directory,
        encoding: 'utf8',
        env: {
            ...process.env,
            GITHUB_ACTIONS: 'false',
            ...env,
        },
    });
}

/**
 * Runs git in a temporary directory.
 *
 * @param {string} directory Temporary directory.
 * @param {string[]} args Git arguments.
 * @returns {object} Spawn result.
 */
function runGit(directory, args) {
    return spawnSync('git', args, {
        cwd: directory,
        encoding: 'utf8',
    });
}

/**
 * Initializes a git repository with committed valid fixtures.
 *
 * @param {string} directory Temporary directory.
 * @returns {void}
 */
function initRepository(directory) {
    const commands = [
        ['init', '-q'],
        ['config', 'user.email', 'test@example.com'],
        ['config', 'user.name', 'Test User'],
        ['config', 'core.autocrlf', 'false'],
        ['config', 'core.hooksPath', '.git/hooks'],
        ['config', 'commit.gpgsign', 'false'],
    ];

    commands.forEach((args) => {
        const result = runGit(directory, args);

        assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
    });

    writeFixtures(directory);

    const add = runGit(directory, ['add', '-A']);
    assert.equal(add.status, 0, add.stderr);

    const commit = runGit(directory, ['commit', '-q', '-m', 'initial']);
    assert.equal(commit.status, 0, commit.stderr);
}

/**
 * Creates a temporary directory with a source directory and removes it after the callback.
 *
 * @param {Function} callback Test callback.
 * @returns {void}
 */
function withTempDirectory(callback) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'check-data-'));
    fs.mkdirSync(path.join(directory, 'source'));

    try {
        callback(directory);
    } finally {
        fs.rmSync(directory, {
            recursive: true,
            force: true,
        });
    }
}

test('accepts valid files', () => withTempDirectory((directory) => {
    writeFixtures(directory);

    const result = runCli(directory, []);

    assert.equal(result.status, 0);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
}));

test('reports an unknown company reference', () => withTempDirectory((directory) => {
    const data = fixtures();
    data['source/whotracksme.json'].trackers.alpha_tracker.companyId = 'missing';
    writeFixtures(directory, data);

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Data errors found: source\/whotracksme\.json/);
    assert.match(result.stderr, /tracker "alpha_tracker" references unknown company "missing"/);
}));

test('reports an unknown tracker domain', () => withTempDirectory((directory) => {
    const data = fixtures();
    data['source/whotracksme.json'].trackerDomains['example.com'] = 'missing';
    writeFixtures(directory, data);

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /domain "example\.com" references unknown tracker "missing"/);
}));

test('reports an unknown category id', () => withTempDirectory((directory) => {
    const data = fixtures();
    data['source/whotracksme.json'].trackers.alpha_tracker.categoryId = 99;
    writeFixtures(directory, data);

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /tracker "alpha_tracker" has unknown category id 99/);
}));

test('reports broken JSON', () => withTempDirectory((directory) => {
    writeFixtures(directory);
    fs.writeFileSync(path.join(directory, 'source/whotracksme.json'), '{', 'utf8');

    const result = runCli(directory, []);

    assert.equal(result.status, 2);
    assert.match(result.stderr, /Cannot parse source\/whotracksme\.json/);
}));

test('reports a missing file', () => withTempDirectory((directory) => {
    writeFixtures(directory);
    fs.rmSync(path.join(directory, 'source/whotracksme_companies.json'));

    const result = runCli(directory, []);

    assert.equal(result.status, 2);
    assert.match(result.stderr, /Cannot read source\/whotracksme_companies\.json/);
}));

test('rejects --apply', () => withTempDirectory((directory) => {
    writeFixtures(directory);

    const result = runCli(directory, ['--apply']);

    assert.equal(result.status, 2);
    assert.match(result.stderr, /Usage: node scripts\/check-data\.mjs/);
}));

test('limits the reported errors', () => withTempDirectory((directory) => {
    const data = fixtures();
    const { trackers } = data['source/whotracksme.json'];

    for (let index = 0; index < 150; index += 1) {
        trackers[`tracker_${index}`] = {
            name: 'Tracker',
            categoryId: 6,
            url: null,
            companyId: 'missing',
        };
    }

    writeFixtures(directory, data);

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /\.\.\. and 50 more/);
}));

test('checks companies and separates file sections', () => withTempDirectory((directory) => {
    const data = fixtures();
    data['source/whotracksme.json'].trackers.alpha_tracker.companyId = 'missing';
    data['source/whotracksme_companies.json'].companies.alpha.name = 42;
    writeFixtures(directory, data);

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /company "alpha" must have a string "name"/);
    assert.match(
        result.stderr,
        /Data errors found: source\/whotracksme\.json[\s\S]*\n\nData errors found: source\/whotracksme_companies\.json/,
    );
}));

test('resolves references through the manual overrides', () => withTempDirectory((directory) => {
    const data = fixtures();
    data['source/whotracksme.json'].trackers.alpha_tracker.companyId = 'override_company';
    data['source/whotracksme.json'].trackers.beta_tracker.companyId = 'missing_company';
    data['source/whotracksme.json'].trackerDomains['override.example'] = 'override_tracker';
    writeFixtures(directory, data);

    writeJson(directory, 'source/companies.json', {
        timeUpdated: '2024-01-01',
        companies: {
            override_company: {
                name: 'Override Company',
                websiteUrl: null,
                description: null,
            },
        },
    });
    writeJson(directory, 'source/trackers.json', {
        timeUpdated: '2024-01-01',
        categories: {
            0: 'advertising',
        },
        trackers: {
            beta_tracker: {
                name: 'Beta Override',
                categoryId: 0,
                url: null,
                companyId: 'override_company',
            },
            override_tracker: {
                name: 'Override Tracker',
                categoryId: 0,
                url: null,
                companyId: null,
            },
        },
        trackerDomains: {},
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 0);
    assert.equal(result.stderr, [
        'Warning: source/whotracksme.json has errors in overridden records',
        '  tracker "beta_tracker" references unknown company "missing_company"',
        '',
    ].join('\n'));
}));

test('accepts a category from the manual overrides', () => withTempDirectory((directory) => {
    const data = fixtures();
    data['source/whotracksme.json'].trackers.alpha_tracker.categoryId = 101;
    writeFixtures(directory, data);
    writeJson(directory, 'source/trackers.json', {
        timeUpdated: '2024-01-01',
        categories: {
            101: 'telemetry',
        },
        trackers: {},
        trackerDomains: {},
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
}));

test('reports a category without a manual override', () => withTempDirectory((directory) => {
    const data = fixtures();
    data['source/whotracksme.json'].trackers.alpha_tracker.categoryId = 101;
    writeFixtures(directory, data);

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /tracker "alpha_tracker" has unknown category id 101/);
}));

test('--staged reads the index instead of the working tree', () => withTempDirectory((directory) => {
    initRepository(directory);

    const broken = fixtures();
    broken['source/whotracksme.json'].trackerDomains['broken.example'] = 'missing';
    writeFixtures(directory, broken);

    const stagedResult = runCli(directory, ['--staged']);

    assert.equal(stagedResult.status, 0);

    const add = runGit(directory, ['add', '-A']);
    assert.equal(add.status, 0, add.stderr);

    writeFixtures(directory);

    const brokenIndexResult = runCli(directory, ['--staged']);

    assert.equal(brokenIndexResult.status, 1);

    const worktreeResult = runCli(directory, []);

    assert.equal(worktreeResult.status, 0);
}));

test('--rev reads the commit instead of the working tree', () => withTempDirectory((directory) => {
    initRepository(directory);

    const broken = fixtures();
    broken['source/whotracksme.json'].trackerDomains['broken.example'] = 'missing';
    writeFixtures(directory, broken);

    const revResult = runCli(directory, ['--rev', 'HEAD']);

    assert.equal(revResult.status, 0);
    assert.equal(revResult.stderr, '');

    const worktreeResult = runCli(directory, []);

    assert.equal(worktreeResult.status, 1);
    assert.match(worktreeResult.stderr, /references unknown tracker "missing"/);
}));

/**
 * Asserts that invalid raw categories fail even when overrides exist.
 *
 * @param {string|object|Array} categories Categories value to write, or
 * "missing" to remove the section.
 * @returns {void}
 */
function expectInvalidCategories(categories) {
    withTempDirectory((directory) => {
        const data = fixtures();
        const trackers = data['source/whotracksme.json'];

        if (categories === 'missing') {
            delete trackers.categories;
        } else {
            trackers.categories = categories;
        }

        writeFixtures(directory, data);
        writeJson(directory, 'source/trackers.json', {
            timeUpdated: '2024-01-01',
            categories: {
                101: 'telemetry',
            },
            trackers: {},
            trackerDomains: {},
        });

        const result = runCli(directory, []);

        assert.equal(result.status, 1);
        assert.match(result.stderr, /"categories" must be a non-empty object/);
    });
}

test('reports missing raw categories with overrides present', () => {
    expectInvalidCategories('missing');
});

test('reports array raw categories with overrides present', () => {
    expectInvalidCategories([]);
});

test('reports empty raw categories with overrides present', () => {
    expectInvalidCategories({});
});

test('reports string raw categories with overrides present', () => {
    expectInvalidCategories('x');
});

test('warns about a valid worktree change', () => withTempDirectory((directory) => {
    initRepository(directory);

    const data = fixtures();
    data['source/whotracksme.json'].timeUpdated = '2024-02-02';
    writeJson(directory, 'source/whotracksme.json', data['source/whotracksme.json']);

    const result = runCli(directory, []);

    assert.equal(result.status, 0);
    assert.equal(result.stderr, `${TRACKERS_DIFF_WARNING}\n`);

    const stagedResult = runCli(directory, ['--staged']);

    assert.equal(stagedResult.status, 0);
    assert.equal(stagedResult.stderr, '');
}));

test('warns about a staged change', () => withTempDirectory((directory) => {
    initRepository(directory);

    const data = fixtures();
    data['source/whotracksme.json'].timeUpdated = '2024-02-02';
    writeJson(directory, 'source/whotracksme.json', data['source/whotracksme.json']);

    const add = runGit(directory, ['add', 'source/whotracksme.json']);
    assert.equal(add.status, 0, add.stderr);

    const result = runCli(directory, ['--staged']);

    assert.equal(result.status, 0);
    assert.equal(result.stderr, `${TRACKERS_DIFF_WARNING}\n`);

    const worktreeResult = runCli(directory, []);

    assert.equal(worktreeResult.status, 0);
    assert.equal(worktreeResult.stderr, `${TRACKERS_DIFF_WARNING}\n`);
}));

test('does not warn when the files match HEAD', () => withTempDirectory((directory) => {
    initRepository(directory);

    const result = runCli(directory, []);

    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
}));

test('does not warn about HEAD in revision mode', () => withTempDirectory((directory) => {
    initRepository(directory);

    const data = fixtures();
    data['source/whotracksme.json'].timeUpdated = '2024-02-02';
    writeJson(directory, 'source/whotracksme.json', data['source/whotracksme.json']);

    const result = runCli(directory, ['--rev', 'HEAD']);

    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
}));

test('warns and fails on a broken change', () => withTempDirectory((directory) => {
    initRepository(directory);

    const data = fixtures();
    data['source/whotracksme.json'].trackerDomains['broken.example'] = 'missing';
    writeJson(directory, 'source/whotracksme.json', data['source/whotracksme.json']);

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.ok(result.stderr.startsWith(`${TRACKERS_DIFF_WARNING}\n`));
    assert.match(result.stderr, /Data errors found: source\/whotracksme\.json/);
    assert.match(result.stderr, /domain "broken\.example" references unknown tracker "missing"/);
}));

test('reports an unknown category in an override tracker', () => withTempDirectory((directory) => {
    writeFixtures(directory);
    writeOverrides(directory, {
        trackers: {
            override_tracker: {
                name: 'Override Tracker',
                categoryId: 999999,
                url: null,
                companyId: null,
            },
        },
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Data errors found: source\/trackers\.json/);
    assert.match(result.stderr, /tracker "override_tracker" has unknown category id 999999/);
}));

test('reports an unknown company in an override tracker', () => withTempDirectory((directory) => {
    writeFixtures(directory);
    writeOverrides(directory, {
        trackers: {
            override_tracker: {
                name: 'Override Tracker',
                categoryId: 6,
                url: null,
                companyId: 'missing_company',
            },
        },
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Data errors found: source\/trackers\.json/);
    assert.match(
        result.stderr,
        /tracker "override_tracker" references unknown company "missing_company"/,
    );
}));

test('reports an invalid override of a raw tracker', () => withTempDirectory((directory) => {
    writeFixtures(directory);
    writeOverrides(directory, {
        trackers: {
            alpha_tracker: {
                name: 'Alpha Tracker',
                categoryId: 6,
                url: null,
                companyId: 'missing_company',
            },
        },
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Data errors found: source\/trackers\.json/);
    assert.match(
        result.stderr,
        /tracker "alpha_tracker" references unknown company "missing_company"/,
    );
    assert.doesNotMatch(result.stderr, /Data errors found: source\/whotracksme\.json/);
}));

test('reports a non-string tracker name in an override', () => withTempDirectory((directory) => {
    writeFixtures(directory);
    writeOverrides(directory, {
        trackers: {
            override_tracker: {
                name: 42,
                categoryId: 6,
                url: null,
                companyId: null,
            },
        },
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Data errors found: source\/trackers\.json/);
    assert.match(result.stderr, /tracker "override_tracker" must have a string "name"/);
}));

test('warns about a corrupt raw tracker reference fixed by an override', () => withTempDirectory((directory) => {
    const data = fixtures();
    data['source/whotracksme.json'].trackers.alpha_tracker.companyId = 'missing_company';
    writeFixtures(directory, data);
    writeOverrides(directory, {
        trackers: {
            alpha_tracker: {
                name: 'Alpha Tracker',
                categoryId: 6,
                url: null,
                companyId: 'alpha',
            },
        },
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 0);
    assert.equal(result.stderr, [
        'Warning: source/whotracksme.json has errors in overridden records',
        '  tracker "alpha_tracker" references unknown company "missing_company"',
        '',
    ].join('\n'));
}));

test('reports a raw schema error even when the tracker is overridden', () => withTempDirectory((directory) => {
    const data = fixtures();
    data['source/whotracksme.json'].trackers.alpha_tracker.name = 42;
    writeFixtures(directory, data);
    writeOverrides(directory, {
        trackers: {
            alpha_tracker: {
                name: 'Alpha Tracker',
                categoryId: 6,
                url: null,
                companyId: 'alpha',
            },
        },
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Data errors found: source\/whotracksme\.json/);
    assert.match(result.stderr, /tracker "alpha_tracker" must have a string "name"/);
    assert.doesNotMatch(result.stderr, /Data errors found: source\/trackers\.json/);
    assert.doesNotMatch(result.stderr, /has errors in overridden records/);
}));

test('accepts a new valid override tracker', () => withTempDirectory((directory) => {
    writeFixtures(directory);
    writeOverrides(directory, {
        trackers: {
            override_tracker: {
                name: 'Override Tracker',
                categoryId: 6,
                url: null,
                companyId: 'alpha',
            },
        },
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
}));

test('reports an unknown tracker in an override domain', () => withTempDirectory((directory) => {
    writeFixtures(directory);
    writeOverrides(directory, {
        trackerDomains: {
            'bad.example': 'missing_tracker',
        },
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Data errors found: source\/trackers\.json/);
    assert.match(result.stderr, /domain "bad\.example" references unknown tracker "missing_tracker"/);
}));

test('accepts an override domain pointing to an override tracker', () => withTempDirectory((directory) => {
    writeFixtures(directory);
    writeOverrides(directory, {
        trackers: {
            override_tracker: {
                name: 'Override Tracker',
                categoryId: 6,
                url: null,
                companyId: null,
            },
        },
        trackerDomains: {
            'override.example': 'override_tracker',
        },
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
}));

test('reports an invalid override of a raw domain with a warning', () => withTempDirectory((directory) => {
    const data = fixtures();
    data['source/whotracksme.json'].trackerDomains['alpha.example'] = 'missing_raw';
    writeFixtures(directory, data);
    writeOverrides(directory, {
        trackerDomains: {
            'alpha.example': 'missing_override',
        },
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Data errors found: source\/trackers\.json/);
    assert.match(
        result.stderr,
        /domain "alpha\.example" references unknown tracker "missing_override"/,
    );
    assert.match(result.stderr, /Warning: source\/whotracksme\.json has errors in overridden records/);
    assert.match(
        result.stderr,
        /domain "alpha\.example" references unknown tracker "missing_raw"/,
    );
}));

test('warns about a corrupt raw domain reference fixed by an override', () => withTempDirectory((directory) => {
    const data = fixtures();
    data['source/whotracksme.json'].trackerDomains['alpha.example'] = 'missing_raw';
    writeFixtures(directory, data);
    writeOverrides(directory, {
        trackerDomains: {
            'alpha.example': 'alpha_tracker',
        },
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 0);
    assert.equal(result.stderr, [
        'Warning: source/whotracksme.json has errors in overridden records',
        '  domain "alpha.example" references unknown tracker "missing_raw"',
        '',
    ].join('\n'));
}));

test('reports a raw schema error even when the domain is overridden', () => withTempDirectory((directory) => {
    const data = fixtures();
    data['source/whotracksme.json'].trackerDomains['alpha.example'] = 42;
    writeFixtures(directory, data);
    writeOverrides(directory, {
        trackerDomains: {
            'alpha.example': 'alpha_tracker',
        },
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Data errors found: source\/whotracksme\.json/);
    assert.match(
        result.stderr,
        /domain "alpha\.example" must reference a tracker id string/,
    );
    assert.doesNotMatch(result.stderr, /has errors in overridden records/);
}));

test('reports a raw and overridden record once', () => withTempDirectory((directory) => {
    const data = fixtures();
    data['source/whotracksme.json'].trackers.alpha_tracker.companyId = 'missing_raw';
    writeFixtures(directory, data);
    writeOverrides(directory, {
        trackers: {
            alpha_tracker: {
                name: 'Alpha Tracker',
                categoryId: 6,
                url: null,
                companyId: 'missing_override',
            },
        },
    });

    const result = runCli(directory, []);
    const sections = result.stderr.match(/Data errors found: source\/trackers\.json/g) || [];
    const messages = result.stderr.match(/references unknown company/g) || [];

    assert.equal(result.status, 1);
    assert.equal(sections.length, 1);
    assert.doesNotMatch(result.stderr, /Data errors found: source\/whotracksme\.json/);
    assert.match(result.stderr, /Warning: source\/whotracksme\.json has errors in overridden records/);
    assert.match(result.stderr, /references unknown company "missing_raw"/);
    assert.match(result.stderr, /references unknown company "missing_override"/);
    assert.equal(messages.length, 2);
}));

test('accepts an override category for an override tracker', () => withTempDirectory((directory) => {
    writeFixtures(directory);
    writeOverrides(directory, {
        categories: {
            101: 'telemetry',
        },
        trackers: {
            override_tracker: {
                name: 'Override Tracker',
                categoryId: 101,
                url: null,
                companyId: null,
            },
        },
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
}));

test('reports a non-string override company name', () => withTempDirectory((directory) => {
    writeFixtures(directory);
    writeOverrides(directory, {
        companies: {
            override_company: {
                name: 42,
                websiteUrl: null,
                description: null,
            },
        },
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Data errors found: source\/companies\.json/);
    assert.match(result.stderr, /company "override_company" must have a string "name"/);
}));

test('reports a non-object override section', () => withTempDirectory((directory) => {
    writeFixtures(directory);
    writeOverrides(directory, {
        trackers: [],
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Data errors found: source\/trackers\.json/);
    assert.match(result.stderr, /"trackers" must be an object/);
}));

test('annotates override errors in GitHub Actions', () => withTempDirectory((directory) => {
    writeFixtures(directory);
    writeOverrides(directory, {
        trackers: {
            override_tracker: {
                name: 'Override Tracker',
                categoryId: 999999,
                url: null,
                companyId: null,
            },
        },
    });

    const result = runCli(directory, [], {
        GITHUB_ACTIONS: 'true',
    });

    assert.equal(result.status, 1);
    assert.match(result.stdout, /::error file=source\/trackers\.json,line=\d+::/);
    assert.match(result.stdout, /has unknown category id 999999/);
}));

test('reports the raw file before the override file', () => withTempDirectory((directory) => {
    const data = fixtures();
    data['source/whotracksme.json'].trackers.beta_tracker.name = 42;
    writeFixtures(directory, data);
    writeOverrides(directory, {
        trackers: {
            override_tracker: {
                name: 'Override Tracker',
                categoryId: 999999,
                url: null,
                companyId: null,
            },
        },
    });

    const result = runCli(directory, []);
    const rawIndex = result.stderr.indexOf('Data errors found: source/whotracksme.json');
    const overrideIndex = result.stderr.indexOf('Data errors found: source/trackers.json');

    assert.equal(result.status, 1);
    assert.ok(rawIndex !== -1);
    assert.ok(overrideIndex !== -1);
    assert.ok(rawIndex < overrideIndex);
}));

test('reports a missing override categories section', () => withTempDirectory((directory) => {
    writeFixtures(directory);
    writeJson(directory, 'source/trackers.json', {
        timeUpdated: '2024-01-01',
        trackers: {},
        trackerDomains: {},
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Data errors found: source\/trackers\.json/);
    assert.match(result.stderr, /"categories" must be an object/);
}));

test('reports a missing override trackers section', () => withTempDirectory((directory) => {
    writeFixtures(directory);
    writeJson(directory, 'source/trackers.json', {
        timeUpdated: '2024-01-01',
        categories: {},
        trackerDomains: {},
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Data errors found: source\/trackers\.json/);
    assert.match(result.stderr, /"trackers" must be an object/);
}));

test('reports a missing override trackerDomains section', () => withTempDirectory((directory) => {
    writeFixtures(directory);
    writeJson(directory, 'source/trackers.json', {
        timeUpdated: '2024-01-01',
        categories: {},
        trackers: {},
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Data errors found: source\/trackers\.json/);
    assert.match(result.stderr, /"trackerDomains" must be an object/);
}));

test('reports a missing override companies section', () => withTempDirectory((directory) => {
    writeFixtures(directory);
    writeJson(directory, 'source/companies.json', {
        timeUpdated: '2024-01-01',
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Data errors found: source\/companies\.json/);
    assert.match(result.stderr, /"companies" must be an object/);
}));

test('does not cascade company references without raw companies', () => withTempDirectory((directory) => {
    const data = fixtures();
    delete data['source/whotracksme_companies.json'].companies;
    writeFixtures(directory, data);

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /"companies" must be an object/);
    assert.doesNotMatch(result.stderr, /unknown company/);
}));

test('does not cascade tracker references without raw trackers', () => withTempDirectory((directory) => {
    const data = fixtures();
    delete data['source/whotracksme.json'].trackers;
    writeFixtures(directory, data);

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /"trackers" must be an object/);
    assert.doesNotMatch(result.stderr, /unknown tracker/);
}));

test('does not cascade category references without raw categories', () => withTempDirectory((directory) => {
    const data = fixtures();
    delete data['source/whotracksme.json'].categories;
    writeFixtures(directory, data);

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /"categories" must be a non-empty object/);
    assert.doesNotMatch(result.stderr, /unknown category id/);
}));

test('does not cascade company references without an override companies section', () => withTempDirectory((directory) => {
    const data = fixtures();
    data['source/whotracksme.json'].trackers.alpha_tracker.companyId = 'override_company';
    writeFixtures(directory, data);
    writeJson(directory, 'source/companies.json', {
        timeUpdated: '2024-01-01',
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /"companies" must be an object/);
    assert.doesNotMatch(result.stderr, /unknown company/);
}));

test('does not cascade tracker references without an override trackers section', () => withTempDirectory((directory) => {
    const data = fixtures();
    data['source/whotracksme.json'].trackerDomains['override.example'] = 'override_tracker';
    writeFixtures(directory, data);
    writeJson(directory, 'source/trackers.json', {
        timeUpdated: '2024-01-01',
        categories: {},
        trackerDomains: {},
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /"trackers" must be an object/);
    assert.doesNotMatch(result.stderr, /unknown tracker/);
}));

test('does not cascade category references without an override categories section', () => withTempDirectory((directory) => {
    const data = fixtures();
    data['source/whotracksme.json'].trackers.alpha_tracker.categoryId = 101;
    writeFixtures(directory, data);
    writeJson(directory, 'source/trackers.json', {
        timeUpdated: '2024-01-01',
        trackers: {},
        trackerDomains: {},
    });

    const result = runCli(directory, []);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /"categories" must be an object/);
    assert.doesNotMatch(result.stderr, /unknown category id/);
}));
