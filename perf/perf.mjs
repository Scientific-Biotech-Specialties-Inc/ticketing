// Runs the isolated perf stack. Usage: node perf/perf.mjs <command>   (see perf/README.md)
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const composeFile = join(root, 'docker-compose.perf.yml');
const results = join(root, 'perf', 'results');
const SAMPLE_MS = 10000;

// Only these host variables may change the stack. The root .env is never read, so development or
// Azure settings cannot leak in.
const ALLOWED = ['PERF_VUS', 'PERF_SEED_SIZE', 'PERF_API_RATE_LIMIT'];

const composeArgs = ['compose', '--project-directory', root, '--env-file', join(root, 'perf', 'empty.env'), '-f', composeFile];

function composeOptions(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const name of Object.keys(env)) {
    if (name.startsWith('COMPOSE_')) delete env[name];
  }
  return { cwd: root, env, maxBuffer: 256 * 1024 * 1024 };
}

function compose(args, extra = {}) {
  const result = spawnSync('docker', [...composeArgs, ...args], { ...composeOptions(extra), stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

/** Runs a compose command and returns what it printed. */
async function composeOutput(...args) {
  const { stdout } = await promisify(execFile)('docker', [...composeArgs, ...args], composeOptions());
  return stdout.trim();
}

const sql = (query) =>
  composeOutput('exec', '-T', '-e', 'MYSQL_PWD=perf', 'db', 'mysql', '-uroot', '--batch', '--skip-column-names', 'ticketing_system_perf', '-e', query);

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

/** The commit being tested, marked when application code has uncommitted changes. */
function commit() {
  const dirty = git('status', '--porcelain', '--', 'services', 'packages', 'frontend', 'Dockerfile.gateway', 'nginx.gateway.conf.template', 'docker-compose.perf.yml');
  return git('rev-parse', '--short', 'HEAD') + (dirty ? '-dirty' : '');
}

/**
 * Prepares the image build folders the way CI does: the files git knows about (with uncommitted
 * edits) plus the shared packages. Ignored files, such as local keys and .env, stay out.
 */
function stageBuild() {
  const build = join(root, 'perf', '.build');
  rmSync(build, { recursive: true, force: true });
  for (const service of readdirSync(join(root, 'services'))) {
    if (!existsSync(join(root, 'services', service, 'Dockerfile'))) continue;
    const files = git('ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', `services/${service}`);
    for (const file of files.split('\0').filter(Boolean)) {
      const source = join(root, file);
      if (existsSync(source)) cpSync(source, join(build, file.slice('services/'.length)));
    }
    cpSync(join(root, 'packages'), join(build, service, 'packages'), {
      recursive: true,
      filter: (path) => !['vendor', 'tests'].includes(basename(path)),
    });
  }
}

/** One line of CPU, memory, database connections and queue length, to see which part fills up first. */
async function sample(file) {
  const ids = (await composeOutput('ps', '-q')).split('\n');
  const [stats, connections, queue] = await Promise.all([
    promisify(execFile)('docker', ['stats', '--no-stream', '--format', '{{.Name}} {{.CPUPerc}} {{.MemUsage}}', ...ids]),
    sql("SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Threads_connected'"),
    composeOutput('exec', '-T', 'redis', 'redis-cli', 'LLEN', 'laravel_database_queues:default'),
  ]);
  const containers = Object.fromEntries(
    stats.stdout.trim().split('\n').map((line) => {
      const [name, cpu, memory] = line.split(' ');
      return [name.replace(/^ticketing-perf-|-1$/g, ''), { cpu: parseFloat(cpu), memory }];
    }),
  );
  appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), connections: Number(connections), queue: Number(queue), containers })}\n`);
}

/** The slow queries of the last run, grouped by shape, with one real example of each. */
const SLOW_QUERIES = `
  SELECT COUNT(*), ROUND(AVG(ms)), ROUND(MAX(ms)), MAX(rows_examined), LEFT(REGEXP_REPLACE(MIN(query), '[[:space:]]+', ' '), 3000)
  FROM (
    SELECT TIME_TO_SEC(query_time) * 1000 + MICROSECOND(query_time) / 1000 AS ms, rows_examined, CONVERT(sql_text USING utf8mb4) AS query
    FROM mysql.slow_log WHERE db = 'ticketing_system_perf'
  ) AS slow
  GROUP BY LEFT(REGEXP_REPLACE(LEFT(query, 2000), "[0-9]+|'[^']*'|[?, ]+", ''), 500)
  ORDER BY SUM(ms) DESC LIMIT 25`;

/** Runs a scenario and returns its result. The exit code is not zero when a limit was missed. */
async function runScenario(scenario) {
  mkdirSync(results, { recursive: true });
  const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${scenario}`;
  const file = (ending) => join(results, `${runId}${ending}`);
  const since = new Date().toISOString();
  const seedSize = Number(await sql("SELECT COUNT(*) FROM tickets WHERE ticket_number LIKE 'PERF-%'")) >= 50000 ? 'full' : 'small';
  await sql('TRUNCATE TABLE mysql.slow_log');

  let sampling = null;
  const timer = setInterval(() => {
    sampling ??= sample(file('-stats.jsonl'))
      .catch((error) => console.error(`No stats sample: ${error.message.split('\n')[0]}`))
      .finally(() => { sampling = null; });
  }, SAMPLE_MS);
  const args = [...composeArgs, 'run', '--rm', 'k6', 'run', `/k6/scenarios/${scenario}.js`];
  const child = spawn('docker', args, { ...composeOptions({ GIT_SHA: commit(), RUN_ID: runId, PERF_SEED_SIZE: seedSize }), stdio: 'inherit' });
  const exitCode = await new Promise((done, fail) => child.on('error', fail).on('exit', done));
  clearInterval(timer);
  await sampling;

  writeFileSync(file('-slow.tsv'), `count\tavg_ms\tmax_ms\tmax_rows_examined\texample\n${await sql(SLOW_QUERIES)}\n`);
  // php-fpm writes this line when every worker of a service is busy.
  const log = await composeOutput('logs', '--no-color', '--since', since);
  const full = [...new Set([...log.matchAll(/^(\S+?)(?:-\d+)?\s+\|.*max_children/gm)].map((match) => match[1]))];
  if (!existsSync(file('.json'))) throw new Error('k6 stopped without a result.');
  const result = { ...JSON.parse(readFileSync(file('.json'), 'utf8')), out_of_workers: full };
  writeFileSync(file('.json'), JSON.stringify(result, null, 2));
  console.log(`Ran out of PHP workers: ${full.join(', ') || 'none'}\nSaved perf/results/${runId}.json`);
  return { runId, exitCode, result };
}

function checkScenario(scenario) {
  if (/^[a-z]+$/.test(scenario ?? '') && existsSync(join(root, 'perf', 'k6', 'scenarios', `${scenario}.js`))) return;
  console.error('Name a scenario from perf/k6/scenarios, for example: node perf/perf.mjs run smoke');
  process.exit(1);
}

const middle = (list, value) => [...list].sort((a, b) => value(a) - value(b))[Math.floor(list.length / 2)];

/** Edge is on every Windows machine. Elsewhere Lighthouse looks for Chrome by itself. */
function browser() {
  const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  return process.env.CHROME_PATH ?? (existsSync(edge) ? edge : undefined);
}

const commands = {
  up() {
    stageBuild();
    compose(['up', '-d', '--build', '--wait', '--wait-timeout', '900']);
    // nginx looks up service addresses only when it starts, and recreated containers get new ones.
    compose(['restart', 'ticketing-gateway', 'ticketing-web', 'customer-ticketing-web']);
    console.log('\nEmployee portal: http://localhost:8088/ticketing/\nCustomer portal: http://localhost:8089/');
  },
  seed() {
    compose(['run', '--rm', 'seed']);
    compose(['run', '--rm', 'seed-messages']);
    compose(['run', '--rm', 'tokens']);
  },
  tokens() {
    compose(['run', '--rm', 'tokens']);
  },
  async run(scenario) {
    checkScenario(scenario);
    process.exitCode = (await runScenario(scenario)).exitCode;
  },
  /** Three runs, each on fresh full size data. Keeps the one with the middle p95 over all requests. */
  async measure(scenario) {
    checkScenario(scenario);
    process.env.PERF_SEED_SIZE = 'full';
    const runs = [];
    for (let i = 0; i < 3; i += 1) {
      commands.seed();
      runs.push(await runScenario(scenario));
    }
    const p95 = ({ result }) => result.event_delay?.p95 ?? result.all_requests.p95;
    console.log(`\np95 of the three runs: ${runs.map(p95).join(', ')} ms\nMiddle run: perf/results/${middle(runs, p95).runId}.json`);
  },
  /** Page speed in a real browser on this machine, with Lighthouse's desktop settings. */
  async lighthouse() {
    const { runs, version, pages } = JSON.parse(readFileSync(join(root, 'perf', 'lighthouse', 'pages.json'), 'utf8'));
    const tokens = JSON.parse(await composeOutput('run', '--rm', '--no-deps', '--entrypoint', 'cat', 'tokens', '/perf-tokens/tokens.json'));
    const folder = mkdtempSync(join(tmpdir(), 'perf-lighthouse-'));
    const report = [];
    try {
      for (const page of pages) {
        const headers = join(folder, 'headers.json');
        writeFileSync(headers, JSON.stringify(page.account ? { Authorization: `Bearer ${tokens[page.account][0].token}` } : {}));
        const scores = [];
        for (let i = 0; i < runs; i += 1) {
          const output = join(folder, 'report.json');
          rmSync(output, { force: true });
          const command = `npx --yes lighthouse@${version} "${page.url}" --quiet --preset=desktop --only-categories=performance --output=json --output-path="${output}" --extra-headers="${headers}" --chrome-flags="--headless=new"`;
          // On Windows, Lighthouse can fail to delete its browser profile after writing a good report.
          spawnSync(command, { shell: true, cwd: folder, stdio: 'ignore', env: { ...process.env, CHROME_PATH: browser() } });
          if (!existsSync(output)) throw new Error(`Lighthouse made no report for ${page.name}.`);
          const { audits, categories, finalDisplayedUrl } = JSON.parse(readFileSync(output, 'utf8'));
          if (finalDisplayedUrl !== page.url) throw new Error(`${page.name} ended on ${finalDisplayedUrl}. Make new tokens and try again.`);
          const value = (audit) => Math.round(audits[audit].numericValue);
          scores.push({
            score: Math.round(categories.performance.score * 100),
            first_paint_ms: value('first-contentful-paint'),
            largest_paint_ms: value('largest-contentful-paint'),
            blocking_ms: value('total-blocking-time'),
            transfer_kb: Math.round(audits['total-byte-weight'].numericValue / 1024),
          });
        }
        report.push({ page: page.name, ...middle(scores, (run) => run.largest_paint_ms) });
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
    console.table(report);
    mkdirSync(results, { recursive: true });
    const file = join(results, `${new Date().toISOString().replace(/[:.]/g, '-')}-lighthouse.json`);
    writeFileSync(file, JSON.stringify({ commit: commit(), pages: report }, null, 2));
  },
  status() {
    compose(['ps', '-a']);
  },
  logs(...args) {
    compose(['logs', '--tail', '200', ...args]);
  },
  down() {
    compose(['--profile', 'tools', 'down']);
  },
  /** Also deletes the perf volumes. They belong to the ticketing-perf project only. */
  reset() {
    compose(['--profile', 'tools', 'down', '--volumes']);
  },
};

const [name, ...args] = process.argv.slice(2);
if (!Object.hasOwn(commands, name ?? '')) {
  console.error(`Commands: ${Object.keys(commands).join(', ')}\nSettings: ${ALLOWED.join(', ')}`);
  process.exit(1);
}
await commands[name](...args);
