import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(new URL('./sort-source.mjs', import.meta.url));

/**
 * Creates a company fixture.
 *
 * @param {string} name Company name.
 * @returns {object} Company record.
 */
function company(name) {
    return {
        name,
        websiteUrl: 'https://example.com/',
        description: `${name} description.`,
    };
}

/**
 * Creates a tracker fixture.
 *
 * @param {string} name Tracker name.
 * @param {string} companyId Company ID.
 * @returns {object} Tracker record.
 */
function tracker(name, companyId) {
    return {
        name,
        categoryId: 6,
        url: 'https://example.com/',
        companyId,
    };
}

/**
 * Returns sorted fixture data for all three files.
 *
 * @returns {object} Fixture data by relative path.
 */
function sortedFixtures() {
    return {
        'source/companies.json': {
            timeUpdated: '2024-01-01',
            companies: {
                alpha: company('Alpha'),
                beta: company('Beta'),
            },
        },
        'source/trackers.json': {
            timeUpdated: '2024-01-01',
            categories: {
                0: 'advertising',
            },
            trackers: {
                alpha_tracker: tracker('Alpha Tracker', 'alpha'),
                beta_tracker: tracker('Beta Tracker', 'beta'),
            },
            trackerDomains: {
                'alpha.example': 'alpha_tracker',
                'beta.example': 'beta_tracker',
            },
        },
        'source/vpn_services.json': [
            {
                service_id: 'alpha',
                service_name: 'Alpha',
            },
            {
                service_id: 'beta',
                service_name: 'Beta',
            },
        ],
    };
}

/**
 * Writes JSON fixture data to a file.
 *
 * @param {string} directory Temporary directory.
 * @param {string} relativePath Relative file path.
 * @param {object|Array} data JSON data.
 * @param {string|number} indent JSON indentation.
 * @returns {void}
 */
function writeJson(directory, relativePath, data, indent = 4) {
    const filePath = path.join(directory, relativePath);
    fs.writeFileSync(filePath, `${JSON.stringify(data, null, indent)}\n`, 'utf8');
}

/**
 * Writes all sorted fixtures.
 *
 * @param {string} directory Temporary directory.
 * @returns {void}
 */
function writeSortedFixtures(directory) {
    Object.entries(sortedFixtures()).forEach(([relativePath, data]) => {
        writeJson(directory, relativePath, data);
    });
}

/**
 * Runs the CLI in a temporary directory.
 *
 * @param {string} directory Temporary directory.
 * @param {string|string[]} args CLI arguments.
 * @param {object} env Extra environment variables.
 * @returns {object} Spawn result.
 */
function runCli(directory, args, env = {}) {
    const cliArgs = Array.isArray(args) ? args : [args];

    return spawnSync(process.execPath, [SCRIPT_PATH, ...cliArgs], {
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
 * Initializes a git repository with committed sorted fixture files.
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

    writeSortedFixtures(directory);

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
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sort-source-'));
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

/**
 * Joins stdout and stderr.
 *
 * @param {object} result Spawn result.
 * @returns {string} Combined output.
 */
function output(result) {
    return `${result.stdout}${result.stderr}`;
}

test('accepts sorted and formatted files', () => withTempDirectory((directory) => {
    writeSortedFixtures(directory);

    const result = runCli(directory, '--check');

    assert.equal(result.status, 0);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
}));

test('reports an out-of-order entry', () => withTempDirectory((directory) => {
    writeSortedFixtures(directory);

    const companies = sortedFixtures()['source/companies.json'];
    companies.companies = {
        zeta: company('Zeta'),
        alpha: company('Alpha'),
    };
    writeJson(directory, 'source/companies.json', companies);

    const result = runCli(directory, '--check');
    const text = output(result);

    assert.equal(result.status, 1);
    assert.match(text, /Sorting errors found: source\/companies\.json/);
    assert.match(text, / {2}alpha/);
    assert.match(text, /Run `yarn sort:apply` to fix the files, then stage the changes\./);
}));

test('reports a duplicate service_id', () => withTempDirectory((directory) => {
    writeSortedFixtures(directory);

    const services = [
        {
            service_id: 'alpha',
            service_name: 'Alpha',
        },
        {
            service_id: 'alpha',
            service_name: 'Alpha Copy',
        },
        {
            service_id: 'beta',
            service_name: 'Beta',
        },
    ];
    writeJson(directory, 'source/vpn_services.json', services);

    const result = runCli(directory, '--check');

    assert.equal(result.status, 1);
    assert.match(output(result), /Review manually\./);
}));

test('reports formatting with tabs', () => withTempDirectory((directory) => {
    writeSortedFixtures(directory);

    const companies = sortedFixtures()['source/companies.json'];
    writeJson(directory, 'source/companies.json', companies, '\t');

    const result = runCli(directory, '--check');
    const text = output(result);

    assert.equal(result.status, 1);
    assert.match(text, /Formatting differs: source\/companies\.json/);
    assert.doesNotMatch(text, /Sorting errors/);
}));

test('reports CRLF formatting', () => withTempDirectory((directory) => {
    writeSortedFixtures(directory);

    const filePath = path.join(directory, 'source/companies.json');
    const text = fs.readFileSync(filePath, 'utf8').replace(/\n/g, '\r\n');
    fs.writeFileSync(filePath, text, 'utf8');

    const result = runCli(directory, '--check');

    assert.equal(result.status, 1);
    assert.match(output(result), /Formatting differs:/);
}));

test('applies sorting and formatting', () => withTempDirectory((directory) => {
    const companies = sortedFixtures()['source/companies.json'];
    companies.companies = {
        zeta: company('Zeta'),
        alpha: company('Alpha'),
    };
    writeJson(directory, 'source/companies.json', companies, '\t');

    const trackers = sortedFixtures()['source/trackers.json'];
    trackers.trackers = {
        zeta_tracker: tracker('Zeta Tracker', 'zeta'),
        alpha_tracker: tracker('Alpha Tracker', 'alpha'),
    };
    trackers.trackerDomains = {
        'alpha.example': 'zeta_tracker',
        'beta.example': 'alpha_tracker',
    };
    writeJson(directory, 'source/trackers.json', trackers, '\t');

    const services = [
        {
            service_id: 'beta',
            service_name: 'Beta',
        },
        {
            service_id: 'alpha',
            service_name: 'Alpha',
        },
    ];
    writeJson(directory, 'source/vpn_services.json', services, '\t');

    const applyResult = runCli(directory, '--apply');

    assert.equal(applyResult.status, 0);
    assert.equal(applyResult.stdout, '');
    assert.equal(applyResult.stderr, '');

    const checkResult = runCli(directory, '--check');

    assert.equal(checkResult.status, 0);
    assert.equal(checkResult.stdout, '');
    assert.equal(checkResult.stderr, '');

    const companiesText = fs.readFileSync(path.join(directory, 'source/companies.json'), 'utf8');
    const trackersText = fs.readFileSync(path.join(directory, 'source/trackers.json'), 'utf8');
    const servicesText = fs.readFileSync(path.join(directory, 'source/vpn_services.json'), 'utf8');

    assert.match(companiesText, /^ {4}"timeUpdated"/m);
    assert.doesNotMatch(companiesText, /\t/);
    assert.doesNotMatch(companiesText, /\r\n/);
    assert.ok(companiesText.endsWith('\n'));

    const sortedServices = JSON.parse(servicesText);
    assert.deepEqual(sortedServices.map((service) => service.service_id), ['alpha', 'beta']);

    const sortedTrackers = JSON.parse(trackersText);
    const domainValues = Object.values(sortedTrackers.trackerDomains);
    assert.deepEqual(domainValues, ['alpha_tracker', 'zeta_tracker']);
}));

test('prints GitHub annotations', () => withTempDirectory((directory) => {
    writeSortedFixtures(directory);

    const companies = sortedFixtures()['source/companies.json'];
    companies.companies = {
        zeta: company('Zeta'),
        alpha: company('Alpha'),
    };
    writeJson(directory, 'source/companies.json', companies);

    const result = runCli(directory, '--check', {
        GITHUB_ACTIONS: 'true',
    });

    assert.equal(result.status, 1);
    assert.match(result.stdout, /::error file=source\/companies\.json/);
    assert.match(result.stdout, /is out of order/);
}));

test('limits the reported out-of-order ids', () => withTempDirectory((directory) => {
    writeSortedFixtures(directory);

    const companies = sortedFixtures()['source/companies.json'];
    const records = {};

    for (let index = 150; index >= 0; index -= 1) {
        const id = `entry_${String(index).padStart(3, '0')}`;
        records[id] = company(id);
    }

    companies.companies = records;
    writeJson(directory, 'source/companies.json', companies);

    const result = runCli(directory, '--check');

    assert.equal(result.status, 1);
    assert.match(output(result), /\.\.\. and 50 more/);
}));

test('does not modify files in check mode', () => withTempDirectory((directory) => {
    writeSortedFixtures(directory);

    const companies = sortedFixtures()['source/companies.json'];
    companies.companies = {
        zeta: company('Zeta'),
        alpha: company('Alpha'),
    };
    writeJson(directory, 'source/companies.json', companies);

    const paths = [
        'source/companies.json',
        'source/trackers.json',
        'source/vpn_services.json',
    ];
    const before = paths.map((relativePath) => fs.readFileSync(path.join(directory, relativePath), 'utf8'));

    const result = runCli(directory, '--check');

    assert.equal(result.status, 1);

    paths.forEach((relativePath, index) => {
        const after = fs.readFileSync(path.join(directory, relativePath), 'utf8');

        assert.equal(after, before[index]);
    });
}));

test('reports the domain key for an out-of-order trackerDomains value', () => withTempDirectory((directory) => {
    writeSortedFixtures(directory);

    const trackers = sortedFixtures()['source/trackers.json'];
    trackers.trackerDomains = {
        'alpha.example': 'zeta_tracker',
        'beta.example': 'alpha_tracker',
    };
    writeJson(directory, 'source/trackers.json', trackers);

    const result = runCli(directory, '--check');
    const text = output(result);

    assert.equal(result.status, 1);
    assert.match(text, /Sorting errors found: source\/trackers\.json/);
    assert.match(text, / {2}beta\.example/);
    assert.doesNotMatch(text, / {2}alpha_tracker/);
}));

test('reports a missing file', () => withTempDirectory((directory) => {
    writeSortedFixtures(directory);
    fs.rmSync(path.join(directory, 'source/companies.json'));

    const result = runCli(directory, '--check');

    assert.equal(result.status, 2);
    assert.match(output(result), /Cannot read source\/companies\.json/);
}));

test('accepts a sorted index with --staged', () => withTempDirectory((directory) => {
    initRepository(directory);

    const companies = sortedFixtures()['source/companies.json'];
    companies.companies = {
        zeta: company('Zeta'),
        alpha: company('Alpha'),
    };
    writeJson(directory, 'source/companies.json', companies);

    const worktreeResult = runCli(directory, ['--check']);

    assert.equal(worktreeResult.status, 1);

    const stagedResult = runCli(directory, ['--check', '--staged']);

    assert.equal(stagedResult.status, 0);
    assert.equal(stagedResult.stdout, '');
    assert.equal(stagedResult.stderr, '');
}));

test('reports an unsorted index with --staged', () => withTempDirectory((directory) => {
    initRepository(directory);

    const companies = sortedFixtures()['source/companies.json'];
    companies.companies = {
        zeta: company('Zeta'),
        alpha: company('Alpha'),
    };
    writeJson(directory, 'source/companies.json', companies);

    const add = runGit(directory, ['add', 'source/companies.json']);
    assert.equal(add.status, 0, add.stderr);

    writeSortedFixtures(directory);

    const worktreeResult = runCli(directory, ['--check']);

    assert.equal(worktreeResult.status, 0);

    const stagedResult = runCli(directory, ['--check', '--staged']);

    assert.equal(stagedResult.status, 1);
    assert.match(output(stagedResult), /Sorting errors found: source\/companies\.json/);
}));

test('checks a revision and ignores the working tree', () => withTempDirectory((directory) => {
    initRepository(directory);

    const companies = sortedFixtures()['source/companies.json'];
    companies.companies = {
        zeta: company('Zeta'),
        alpha: company('Alpha'),
    };
    writeJson(directory, 'source/companies.json', companies);

    const worktreeResult = runCli(directory, ['--check']);

    assert.equal(worktreeResult.status, 1);

    const revResult = runCli(directory, ['--check', '--rev', 'HEAD']);

    assert.equal(revResult.status, 0);
    assert.equal(revResult.stdout, '');
    assert.equal(revResult.stderr, '');
}));

test('rejects --apply with a selector', () => withTempDirectory((directory) => {
    initRepository(directory);

    const stagedResult = runCli(directory, ['--apply', '--staged']);

    assert.equal(stagedResult.status, 2);
    assert.match(output(stagedResult), /--apply works only with the working tree/);

    const revResult = runCli(directory, ['--apply', '--rev', 'HEAD']);

    assert.equal(revResult.status, 2);
    assert.match(output(revResult), /--apply works only with the working tree/);
}));

test('reports a missing revision', () => withTempDirectory((directory) => {
    initRepository(directory);

    const result = runCli(directory, ['--check', '--rev', 'does-not-exist']);

    assert.equal(result.status, 2);
    assert.match(output(result), /Cannot read source\/companies\.json from does-not-exist:/);
}));

test('rejects --rev without a value', () => withTempDirectory((directory) => {
    writeSortedFixtures(directory);

    const result = runCli(directory, ['--check', '--rev']);

    assert.equal(result.status, 2);
    assert.match(output(result), /--rev requires a commit SHA/);
}));

test('rejects --staged together with --rev', () => withTempDirectory((directory) => {
    writeSortedFixtures(directory);

    const result = runCli(directory, ['--check', '--staged', '--rev', 'HEAD']);

    assert.equal(result.status, 2);
    assert.match(output(result), /Only one of --staged and --rev can be used/);
}));
