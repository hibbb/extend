import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const [version, ...options] = process.argv.slice(2);
const publish = options[0] === '--publish' && options.length === 1;
const remote = 'hibbb';
const publicPaths = ['.', ':(exclude,glob)**/local*'];

function git(...args) {
  return execFileSync('git', args, {cwd: root, encoding: 'utf8'}).trim();
}

function run(command, ...args) {
  execFileSync(command, args, {cwd: root, stdio: 'inherit'});
}

function readJson(path) {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
}

try {
  const validOptions = options.length === 0 || (options.length === 1 && ['--dry-run', '--publish'].includes(options[0]));
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version ?? '') || !validOptions) {
    throw new Error('Usage: npm run release -- <major.minor.patch> [--dry-run | --publish]');
  }

  const tag = `v${version}`;
  const tagRef = `refs/tags/${tag}`;
  const commit = git('rev-parse', 'HEAD');
  const dirty = () => git('status', '--porcelain', '--untracked-files=all', '--', ...publicPaths) !== '';
  if (publish) {
    if (git('branch', '--show-current') !== 'dev' || dirty()) {
      throw new Error('Publish from dev after committing the project changes.');
    }
    run('git', 'fetch', remote, '--tags');
    if (git('rev-parse', `${remote}/dev`) !== commit) {
      throw new Error(`Push or sync dev with ${remote}/dev before publishing.`);
    }
    if (git('merge-base', `${remote}/main`, commit) !== git('rev-parse', `${remote}/main`)) {
      throw new Error(`Merge ${remote}/main into dev before publishing.`);
    }
  }

  const tagExists = git('tag', '--list', tag) === tag;
  if (tagExists && git('rev-parse', `${tagRef}^{commit}`) !== commit) {
    throw new Error(`${tag} already identifies another commit.`);
  }
  run('npm', 'run', 'build:deploy');
  const build = readJson('../dist/deployment/manifest.json');
  const reports = ['fork-results.json', 'launch-results.json'];
  for (const file of reports) {
    const result = readJson(`../test/${file}`);
    if (!result.allPassed || result.sourceSha256 !== build.sourceSha256 || result.compiler !== build.compiler ||
        result.optimizerRuns !== 200 || result.viaIR !== true || result.evmVersion !== 'cancun') {
      throw new Error(`test/${file} does not record passing checks for this contract build.`);
    }
  }

  const output = new URL(`../dist/release/${tag}/`, import.meta.url);
  mkdirSync(output, {recursive: true});
  for (const file of ['creation.hex', 'abi.json', 'standard-input.json']) {
    copyFileSync(new URL(`../dist/deployment/${file}`, import.meta.url), new URL(file, output));
  }
  for (const file of reports) copyFileSync(new URL(`../test/${file}`, import.meta.url), new URL(file, output));
  const mainnet = readJson('../deployments/mainnet.json');
  const deployment = build.runtimeKeccak256 === mainnet.runtimeKeccak256 ? mainnet : null;
  writeFileSync(new URL('manifest.json', output), JSON.stringify({tag, commit, workingTree: dirty(), ...build, deployment}, null, 2) + '\n');

  const logStart = tagExists ? `${tagRef}^` : commit;
  const previous = git('tag', '--merged', logStart, '--list', 'v[0-9]*', '--sort=-version:refname').split('\n')[0];
  const range = previous ? `${previous}..${commit}` : commit;
  const changes = git('log', '--format=- %s (%h)', range);
  writeFileSync(new URL('release-notes.md', output), `# Extend ${tag}\n\n${changes}\n`);
  console.log(`Prepared dist/release/${tag}/`);

  if (publish) {
    if (dirty() || git('rev-parse', 'refs/heads/dev') !== commit) {
      throw new Error('dev or the working tree changed during preparation.');
    }
    if (!tagExists) run('git', 'tag', '-a', tag, commit, '-m', `Extend ${tag}`);
    run('git', 'push', '--atomic', remote, `${commit}:refs/heads/main`, `${tagRef}:${tagRef}`);
    console.log(`${remote}/main and ${tag} now point to ${commit}.`);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
