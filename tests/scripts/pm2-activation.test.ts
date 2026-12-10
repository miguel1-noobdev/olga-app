import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

const scriptPath = resolve(process.cwd(), 'ops/scripts/activate-pm2-release.sh');
const releaseSha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const rollbackSha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const node24Manifest = '{"engines":{"node":"24.x"}}';
const temporaryDirectories: string[] = [];

type CandidateOptions = {
  activationSignal?: 'INT' | 'TERM';
  activationSignalCommand?: 'describe' | 'start';
  prestartDescribeFailure?: 'absent' | 'unknown' | 'wrong-app' | 'mixed';
  prestartDeleteFails?: boolean;
  candidateDeleteFails?: boolean;
  candidateStartFails?: boolean;
  currentTarget?: 'candidate' | 'rollback';
  currentLinkDrift?: boolean;
  recoveryCurrentLinkDrift?: boolean;
  mutableRollbackRelease?: boolean;
  node24Version?: string;
  secretsUnavailable?: boolean;
  rootUid?: string;
  rollbackMode?: boolean;
  healthTimeout?: string;
  packageSymlink?: boolean;
  node20Path?: string;
  node20Pm2Version?: string;
  node20Version?: string;
  pidDiagnostic?: string;
  pm2Pids?: string;
  pm2Version?: string;
  procCwd?: string;
  procExe?: string;
  rollbackHealthStatus?: string;
  rollbackManifest?: string;
  curlExit?: string;
  rollbackLinkRestoreFails?: boolean;
  rollbackPids?: string;
  rollbackProcCwd?: string;
  rollbackProcExe?: string;
  rollbackStartFails?: boolean;
};

function command(directory: string, name: string, source: string) {
  writeFileSync(join(directory, name), `#!/bin/sh\n${source}`);
  chmodSync(join(directory, name), 0o755);
}

function run(...arguments_: string[]) {
  return spawnSync('bash', [scriptPath, ...arguments_], { encoding: 'utf8' });
}

function expectRollbackReceipt(stderr: string, outcome: 'passed' | 'failed', status: number, recovery?: 'passed' | 'failed' | 'not-needed') {
  const receipt = stderr.trimEnd().split('\n').at(-1) ?? '';
  const recoveryField = recovery ? ` recovery=${recovery}` : '';

  expect(receipt).toMatch(
    new RegExp(`^rollback=${outcome} expected_current_sha=${releaseSha} target_sha=${rollbackSha} timestamp=\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z status=${status}${recoveryField}$`),
  );
}

function runCandidate(options: CandidateOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), 'botanica-pm2-'));
  const appRoot = join(root, 'app');
  const releaseDir = join(appRoot, 'releases', releaseSha);
  const rollbackDir = join(appRoot, 'releases', rollbackSha);
  const runtime = join(root, 'runtime');
  const poison = join(root, 'poison');
  const bin = join(root, 'bin');
  const config = join(appRoot, 'config', 'node24-runtime.conf');
  const node24 = join(runtime, 'node24');
  const node20 = join(runtime, 'node20');
  const pm2Cli = join(runtime, 'pm2-cli.js');
  const node20Pm2Cli = join(runtime, 'node20-pm2-cli.js');
  const pm2Home = join(root, 'pm2-home');
  const secrets = join(root, 'secrets.env');
  const pm2Calls = join(root, 'pm2-calls');
  const activationSignalSent = join(root, 'activation-signal-sent');
  const activationSignalTarget = join(root, 'activation-signal-target');
  const candidateStarted = join(root, 'candidate-started');
  const node20Pm2Calls = join(root, 'node20-pm2-calls');
  const poisonCalls = join(root, 'poison-calls');
  const mvCalls = join(root, 'mv-calls');
  const pidCalls = join(root, 'pid-calls');
  const node20PidCalls = join(root, 'node20-pid-calls');
  const runuserCalls = join(root, 'runuser-calls');
  temporaryDirectories.push(root);
  mkdirSync(join(releaseDir, 'ops', 'pm2'), { recursive: true });
  mkdirSync(join(rollbackDir, 'ops', 'pm2'), { recursive: true });
  mkdirSync(join(appRoot, 'config'), { recursive: true });
  mkdirSync(runtime);
  mkdirSync(poison);
  mkdirSync(bin);
  mkdirSync(pm2Home);
  const rollbackPm2 = `
    if [ "$2" = start ] && [ "\${ROLLBACK_START_FAIL-}" = 1 ]; then exit 86; fi
    if [ "$2" = start ] && [ "\${CURRENT_LINK_DRIFT-}" = 1 ]; then /usr/bin/ln -sfnT "$EXPECTED_CURRENT_RELEASE" "$CURRENT_LINK"; fi
    if [ "$2" = pid ]; then
      calls=0; [ ! -f "$ROLLBACK_PID_CALLS" ] || calls=$(cat "$ROLLBACK_PID_CALLS")
      calls=$((calls + 1)); printf '%s' "$calls" > "$ROLLBACK_PID_CALLS"
      printf '%s\\n' "$(printf '%s' "$ROLLBACK_PIDS" | cut -d, -f "$calls")"
    fi
  `;
  command(runtime, 'node24', `
    if [ "$1" = '--version' ]; then printf '%s\\n' "$NODE_REPORTED_VERSION"; exit 0; fi
    if [ "$1" = '-e' ]; then exec ${JSON.stringify(process.execPath)} "$@"; fi
    if [ "$1" != "$PM2_CLI" ]; then exit 97; fi
    if [ "$2" = '--version' ]; then printf '%s\\n' "$PM2_REPORTED_VERSION"; exit 0; fi
    printf '%s|%s|%s\\n' "$PM2_NODE_BIN" "$PM2_CWD" "$2" >> "$PM2_CALLS"
    if [ "$PM2_CWD" = "$TARGET_OLD_RELEASE" ]; then
      ${rollbackPm2}
      exit 0
    fi
    if [ "$2" = describe ]; then
      case "\${PRESTART_DESCRIBE_FAILURE-}" in
        absent) printf "%s\\n" "[PM2][WARN] botanica-ob doesn't exist" >&2; exit 44 ;;
        unknown) printf '%s\\n' 'private-pm2-diagnostic' >&2; exit 45 ;;
        wrong-app) printf "%s\\n" "[PM2][WARN] another-app doesn't exist" >&2; exit 46 ;;
        mixed) printf "%s\\n" "[PM2][WARN] botanica-ob doesn't exist" 'private-pm2-diagnostic' >&2; exit 47 ;;
      esac
    fi
    if [ "$2" = delete ]; then
      if [ "\${PRESTART_DELETE_FAIL-}" = 1 ] && [ ! -f "$CANDIDATE_STARTED" ]; then printf '%s\\n' 'private-pm2-diagnostic' >&2; exit 48; fi
      if [ "\${CANDIDATE_DELETE_FAIL-}" = 1 ] && { [ -f "$CANDIDATE_STARTED" ] || [ "\${ROLLBACK_MODE-}" = 1 ]; }; then exit 43; fi
    fi
    if [ "$2" = start ]; then
      : > "$CANDIDATE_STARTED"
      if [ "\${CANDIDATE_START_FAIL-}" = 1 ]; then exit 42; fi
    fi
    if [ "$2" = start ] && [ "\${RECOVERY_CURRENT_LINK_DRIFT-}" = 1 ]; then /usr/bin/ln -sfnT "$TARGET_OLD_RELEASE" "$CURRENT_LINK"; fi
    if [ "$2" = pid ]; then
      if [ -n "\${PID_DIAGNOSTIC-}" ]; then printf '%s\n' "$PID_DIAGNOSTIC" >&2; exit 33; fi
      calls=0; [ ! -f "$PID_CALLS" ] || calls=$(cat "$PID_CALLS")
      calls=$((calls + 1)); printf '%s' "$calls" > "$PID_CALLS"
      printf '%s\\n' "$(printf '%s' "$PM2_PIDS" | cut -d, -f "$calls")"
    fi
  `);
  command(runtime, 'node20', `
    if [ "$1" = '--version' ]; then printf '%s\\n' "$NODE20_REPORTED_VERSION"; exit 0; fi
    if [ "$1" != "$NODE20_PM2_CLI" ]; then exit 97; fi
    if [ "$2" = '--version' ]; then printf '%s\\n' "$NODE20_PM2_REPORTED_VERSION"; exit 0; fi
    printf '%s|%s|%s\\n' "$PM2_NODE_BIN" "$PM2_CWD" "$2" >> "$NODE20_PM2_CALLS"
    ${rollbackPm2}
  `);
  writeFileSync(node20Pm2Cli, '// Node 20 PM2 CLI fixture\n');
  chmodSync(node20Pm2Cli, 0o444);
  writeFileSync(pm2Cli, '// PM2 CLI fixture\n');
  chmodSync(pm2Cli, 0o444);
  for (const name of ['node', 'pm2']) command(poison, name, `printf 'poison\\n' >> "$POISON_CALLS"; exit 99`);
  command(bin, 'id', `case "$1" in -u) printf '%s\\n' "\${ROOT_UID-0}" ;; candidate) exit 0 ;; *) exec /usr/bin/id "$@" ;; esac`);
  command(bin, 'runuser', `
    printf '%s\\n' "$*" >> "$RUNUSER_CALLS"
    if [ -n "\${ACTIVATION_SIGNAL-}" ] && [ ! -f "$ACTIVATION_SIGNAL_SENT" ]; then
      for argument in "$@"; do
        if [ "$argument" = "$ACTIVATION_SIGNAL_COMMAND" ]; then
          # Mark the attempted candidate start even when the controller cancels it.
          [ "$argument" != start ] || : > "$CANDIDATE_STARTED"
          : > "$ACTIVATION_SIGNAL_SENT"
          controller_pid=''
          for controller_argument in "$@"; do
            case "$controller_argument" in
              ACTIVATION_CONTROLLER_PID=*) controller_pid="\${controller_argument#ACTIVATION_CONTROLLER_PID=}" ;;
            esac
          done
          [ -n "$controller_pid" ] || exit 98
          printf '%s|%s\n' "$controller_pid" "$controller_pid" > "$ACTIVATION_SIGNAL_TARGET"
          kill -"$ACTIVATION_SIGNAL" "$controller_pid"
          break
        fi
      done
    fi
    while [ "$1" != '--' ]; do shift; done
    shift
    exec "$@"
  `);
  command(bin, 'mv', `
    printf '%s\\n' "$*" >> "$MV_CALLS"
    for argument in "$@"; do
      case "$argument" in */.current.rollback.*)
        [ "\${ROLLBACK_LINK_RESTORE_FAIL-}" = 1 ] && exit 87 ;;
      esac
    done
    exec /usr/bin/mv "$@"
  `);
  command(bin, 'curl', `printf '%s' "$CURL_STATUS"; exit "\${CURL_EXIT:-0}"`);
  command(bin, 'readlink', `
    case "$2" in
      /proc/5252/exe) printf '%s\\n' "$ROLLBACK_PROC_EXE" ;;
      /proc/5252/cwd) printf '%s\\n' "$ROLLBACK_PROC_CWD" ;;
      /proc/*/exe) printf '%s\\n' "$CANDIDATE_PROC_EXE" ;;
      /proc/*/cwd) printf '%s\\n' "$CANDIDATE_PROC_CWD" ;;
      *) exec /usr/bin/readlink "$@" ;;
    esac
  `);
  writeFileSync(config, [
    `NODE24_BIN=${node24}`,
    'NODE24_VERSION=v24.13.1',
    `NODE24_NPM_CLI=${join(runtime, 'npm-cli.js')}`,
    'NODE24_NPM_VERSION=11.10.0',
    `NODE20_BIN=${options.node20Path ?? node20}`,
    'NODE20_VERSION=v20.19.6',
    `NODE20_PM2_CLI=${node20Pm2Cli}`,
    'NODE20_PM2_VERSION=5.4.3',
    `NODE24_PM2_CLI=${pm2Cli}`,
    'NODE24_PM2_VERSION=5.4.3',
    'PM2_RUN_AS=candidate',
    `PM2_HOME=${pm2Home}`,
    '',
  ].join('\n'));
  chmodSync(config, 0o644);
  const ecosystem = join(releaseDir, 'ops', 'pm2', 'ecosystem.config.cjs');
  const rollbackEcosystem = join(rollbackDir, 'ops', 'pm2', 'ecosystem.config.cjs');
  writeFileSync(ecosystem, 'module.exports = {};\n');
  writeFileSync(rollbackEcosystem, 'module.exports = {};\n');
  writeFileSync(join(rollbackDir, 'package.json'), options.rollbackManifest ?? '{"engines":{"node":">=20.19.0"}}', { mode: 0o444 });
  if (options.packageSymlink) {
    const packageDirectory = join(releaseDir, 'node_modules');
    mkdirSync(packageDirectory);
    symlinkSync('../ops', join(packageDirectory, 'package'));
    chmodSync(packageDirectory, 0o555);
  }
  chmodSync(ecosystem, 0o444);
  chmodSync(rollbackEcosystem, 0o444);
  if (options.mutableRollbackRelease) chmodSync(rollbackEcosystem, 0o644);
  for (const directory of [releaseDir, rollbackDir]) {
    chmodSync(directory, 0o555);
    chmodSync(join(directory, 'ops'), 0o555);
    chmodSync(join(directory, 'ops', 'pm2'), 0o555);
  }
  const currentRelease = options.currentTarget === 'candidate' || (options.rollbackMode && options.currentTarget !== 'rollback')
    ? releaseDir
    : rollbackDir;
  symlinkSync(currentRelease, join(appRoot, 'current'));
  writeFileSync(secrets, 'MONGODB_URI=mongodb://fixture\nNEXTAUTH_SECRET=test\nNEXTAUTH_URL=http://127.0.0.1:3000\nINTERNAL_ACCOUNT_CHECK_ORIGIN=http://127.0.0.1:3000\n');
  chmodSync(secrets, 0o600);

  const activationArguments = options.rollbackMode ? ['--rollback', releaseSha, rollbackSha] : [releaseSha, rollbackSha];
  const result = spawnSync('/usr/bin/unshare', ['-Ur', '/bin/bash', scriptPath, ...activationArguments], {
    encoding: 'utf8',
    env: {
      NODE_ENV: 'test', APP_ROOT: appRoot, NODE24_BIN: join(poison, 'node'), PATH: `${bin}:${poison}:/usr/bin:/bin`,
      ACTIVATION_SIGNAL: options.activationSignal ?? '', ACTIVATION_SIGNAL_SENT: activationSignalSent,
      ACTIVATION_SIGNAL_TARGET: activationSignalTarget, ACTIVATION_SIGNAL_COMMAND: options.activationSignalCommand ?? 'start', CANDIDATE_STARTED: candidateStarted,
      PRESTART_DESCRIBE_FAILURE: options.prestartDescribeFailure ?? '', PRESTART_DELETE_FAIL: options.prestartDeleteFails ? '1' : '',
      ROLLBACK_MODE: options.rollbackMode ? '1' : '',
      CANDIDATE_DELETE_FAIL: options.candidateDeleteFails ? '1' : '', CANDIDATE_START_FAIL: options.candidateStartFails ? '1' : '',
      PM2_CALLS: pm2Calls, PM2_CLI: pm2Cli, PM2_PIDS: options.pm2Pids ?? '4242,4242', PID_DIAGNOSTIC: options.pidDiagnostic ?? '',
      PM2_REPORTED_VERSION: options.pm2Version ?? '5.4.3', NODE_REPORTED_VERSION: options.node24Version ?? 'v24.13.1', NODE20_REPORTED_VERSION: options.node20Version ?? 'v20.19.6',
      ROOT_UID: options.rootUid ?? '0',
      NODE20_PM2_CLI: node20Pm2Cli, NODE20_PM2_CALLS: node20Pm2Calls, NODE20_PM2_REPORTED_VERSION: options.node20Pm2Version ?? '5.4.3',
      ROLLBACK_START_FAIL: options.rollbackStartFails ? '1' : '', ROLLBACK_LINK_RESTORE_FAIL: options.rollbackLinkRestoreFails ? '1' : '',
      CURRENT_LINK_DRIFT: options.currentLinkDrift ? '1' : '', CURRENT_LINK: join(appRoot, 'current'), EXPECTED_CURRENT_RELEASE: releaseDir,
      RECOVERY_CURRENT_LINK_DRIFT: options.recoveryCurrentLinkDrift ? '1' : '', TARGET_OLD_RELEASE: rollbackDir,
      ROLLBACK_PIDS: options.rollbackPids ?? '5252,5252', PID_CALLS: pidCalls, ROLLBACK_PID_CALLS: node20PidCalls,
      MV_CALLS: mvCalls, POISON_CALLS: poisonCalls, CANDIDATE_PROC_CWD: options.procCwd ?? releaseDir,
      CANDIDATE_PROC_EXE: options.procExe ?? node24, ROLLBACK_PROC_CWD: options.rollbackProcCwd ?? rollbackDir,
      ROLLBACK_PROC_EXE: options.rollbackProcExe ?? (options.rollbackManifest === node24Manifest ? node24 : node20), RUNUSER_CALLS: runuserCalls,
      SECRETS_FILE: options.secretsUnavailable ? join(root, 'unavailable-secrets.env') : secrets,
      HEALTH_TIMEOUT_SECONDS: options.healthTimeout ?? (options.rollbackHealthStatus ? '0' : undefined),
      CURL_STATUS: options.rollbackHealthStatus ?? '200', CURL_EXIT: options.curlExit ?? '0',
    },
  });
  for (const directory of [releaseDir, rollbackDir]) {
    chmodSync(directory, 0o755);
    chmodSync(join(directory, 'ops'), 0o755);
    chmodSync(join(directory, 'ops', 'pm2'), 0o755);
  }
  if (options.packageSymlink) chmodSync(join(releaseDir, 'node_modules'), 0o755);
  return {
    activationSignalTarget: () => existsSync(activationSignalTarget) ? readFileSync(activationSignalTarget, 'utf8').trim() : '',
    currentExists: () => existsSync(join(appRoot, 'current')),
    currentTarget: () => readlinkSync(join(appRoot, 'current')),
    mvCalls: () => existsSync(mvCalls) ? readFileSync(mvCalls, 'utf8').trim().split('\n').filter(Boolean) : [],
    pm2Calls: () => existsSync(pm2Calls) ? readFileSync(pm2Calls, 'utf8').trim().split('\n').filter(Boolean) : [],
    node20Pm2Calls: () => existsSync(node20Pm2Calls) ? readFileSync(node20Pm2Calls, 'utf8').trim().split('\n').filter(Boolean) : [],
    poisonUsed: () => existsSync(poisonCalls),
    result,
    runuserCalls: () => existsSync(runuserCalls) ? readFileSync(runuserCalls, 'utf8') : '',
    node20,
    node24,
    pm2Cli,
    releaseDir,
    rollbackDir,
  };
}

afterEach(() => temporaryDirectories.splice(0).forEach((directory) => rmSync(directory, { force: true, recursive: true })));

describe('PM2 release activation script', () => {
  it('is valid executable shell and requires distinct caller-supplied immutable release SHAs', () => {
    const syntax = spawnSync('bash', ['-n', scriptPath], { encoding: 'utf8' });
    const source = readFileSync(scriptPath, 'utf8');

    expect(syntax.status).toBe(0);
    expect(statSync(scriptPath).mode & 0o777).toBe(0o755);
    expect(source).toContain('#!/usr/bin/env bash');
    expect(source).toContain('readonly CANDIDATE_SHA="${1:-}"');
    expect(source).toContain('readonly ROLLBACK_SHA="${2:-}"');
    expect(source).not.toContain('b050790d8dc7ab9638dd74217c18cd770043401f');
    expect(source).toContain('RELEASE_DIR="$APP_ROOT/releases/$CANDIDATE_SHA"');
    expect(source).toContain('ROLLBACK_DIR="$APP_ROOT/releases/$ROLLBACK_SHA"');
    expect(source).toContain('CURRENT_LINK="$APP_ROOT/current"');
    expect(source).toContain('SECRETS_FILE="${SECRETS_FILE:-/etc/botanica-ob/secrets.env}"');

    for (const arguments_ of [[], ['not-a-sha', rollbackSha], [releaseSha], [releaseSha, releaseSha], ['A'.repeat(40), rollbackSha]]) {
      const result = run(...arguments_);

      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain('Distinct full 40-character lowercase candidate and rollback Git SHAs are required.');
    }

    const validSha = run(releaseSha, rollbackSha);

    expect(validSha.status, validSha.stderr).toBe(1);
    expect(validSha.stderr).toContain(`Prepared immutable release is unavailable: ${releaseSha}`);
  });

  it('rejects alternate application roots outside an unprivileged user namespace', () => {
    const alternateRoot = join(tmpdir(), 'alternate-release-root');
    const result = spawnSync('bash', [scriptPath, releaseSha, rollbackSha], {
      encoding: 'utf8',
      env: { APP_ROOT: alternateRoot, NODE_ENV: 'test' },
    });

    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain('Application root override requires an unprivileged user namespace.');
    expect(result.stderr).not.toContain(alternateRoot);
  });

  it('sources root-only secrets silently and accepts the established Mongo variable names', () => {
    const source = readFileSync(scriptPath, 'utf8');

    expect(source).toContain('[[ "$(id -u)" == "0" ]]');
    expect(source).toContain('[[ "$(stat -c \'%u\' "$SECRETS_FILE")" == "0" ]]');
    expect(source).toContain('[[ "$(stat -c \'%a\' "$SECRETS_FILE")" == "600" ]]');
    expect(source).toContain('. "$SECRETS_FILE" >/dev/null 2>&1');

    for (const variable of [
      'MONGO_INITDB_ROOT_USERNAME',
      'MONGO_INITDB_ROOT_PASSWORD',
      'NEXTAUTH_SECRET',
      'NEXTAUTH_URL',
      'INTERNAL_ACCOUNT_CHECK_ORIGIN',
    ]) {
      expect(source).toContain(variable);
    }

    expect(source).toContain('[[ -n ${!required_var:-} ]]');
    expect(source).toContain('MONGODB_URI="mongodb://${MONGO_INITDB_ROOT_USERNAME}:${MONGO_INITDB_ROOT_PASSWORD}@127.0.0.1:27017/botanica-ob?authSource=admin"');
    expect(source).not.toMatch(
      /printf[^\n]*(MONGO_INITDB_ROOT_USERNAME|MONGO_INITDB_ROOT_PASSWORD|MONGODB_URI|NEXTAUTH_SECRET|NEXTAUTH_URL|INTERNAL_ACCOUNT_CHECK_ORIGIN)/,
    );
  });

  it('rolls a successfully activated release back only after validating and proving the old runtime', () => {
    const attempt = runCandidate({ rollbackMode: true });

    expect(attempt.result.status, attempt.result.stderr).toBe(0);
    expect(attempt.result.stderr).toMatch(/^rollback=passed expected_current_sha=.* target_sha=.* timestamp=.* status=0\n$/);
    expectRollbackReceipt(attempt.result.stderr, 'passed', 0);
    expect(attempt.currentTarget()).toBe(attempt.rollbackDir);
    expect(attempt.pm2Calls().map((call) => call.split('|')[2])).toEqual(['delete']);
    expect(attempt.node20Pm2Calls().map((call) => call.split('|')[2])).toEqual(['start', 'pid', 'pid']);
    for (const call of attempt.pm2Calls()) expect(call.split('|').slice(0, 2)).toEqual([attempt.node24, attempt.releaseDir]);
    for (const call of attempt.node20Pm2Calls()) expect(call.split('|').slice(0, 2)).toEqual([attempt.node20, attempt.rollbackDir]);
  });

  it('restores a Node 24 release automatically after a failed candidate start', () => {
    const attempt = runCandidate({ candidateStartFails: true, rollbackManifest: node24Manifest });

    expect(attempt.result.status, attempt.result.stderr).toBe(42);
    expect(attempt.result.stdout).toBe('');
    expect(attempt.result.stderr).toBe('activation=failed; rollback=passed\n');
    expect(attempt.currentTarget()).toBe(attempt.rollbackDir);
    expect(attempt.node20Pm2Calls()).toEqual([]);
    expect(attempt.pm2Calls()).toEqual([
      ...['describe', 'delete', 'start', 'delete'].map((action) => `${attempt.node24}|${attempt.releaseDir}|${action}`),
      ...['start', 'pid', 'pid'].map((action) => `${attempt.node24}|${attempt.rollbackDir}|${action}`),
    ]);
  });

  it('starts and proves a Node 24 rollback after a successful activation', () => {
    const attempt = runCandidate({ rollbackMode: true, rollbackManifest: node24Manifest });

    expect(attempt.result.status, attempt.result.stderr).toBe(0);
    expect(attempt.result.stdout).toBe('');
    expect(attempt.result.stderr).toMatch(/^rollback=passed [^\n]+\n$/);
    expectRollbackReceipt(attempt.result.stderr, 'passed', 0);
    expect(attempt.currentTarget()).toBe(attempt.rollbackDir);
    expect(attempt.node20Pm2Calls()).toEqual([]);
    expect(attempt.pm2Calls()).toEqual([
      `${attempt.node24}|${attempt.releaseDir}|delete`,
      ...['start', 'pid', 'pid'].map((action) => `${attempt.node24}|${attempt.rollbackDir}|${action}`),
    ]);
  });

  it('reports the Node 24 start gate when automatic recovery cannot start that release', () => {
    const attempt = runCandidate({ candidateStartFails: true, rollbackStartFails: true, rollbackManifest: node24Manifest });

    expect(attempt.result.status, attempt.result.stderr).toBe(42);
    expect(attempt.result.stdout).toBe('');
    expect(attempt.result.stderr).toBe('recovery_failed_check=node24_start\nactivation=failed; rollback=failed\n');
    expect(attempt.currentTarget()).toBe(attempt.rollbackDir);
    expect(attempt.node20Pm2Calls()).toEqual([]);
  });

  it.each(['{"engines":{"node":">=20"}}', '{"engines":{}}', 'invalid-json'])('rejects unknown rollback runtime metadata before mutation (%s)', (rollbackManifest) => {
    const attempt = runCandidate({ rollbackManifest });

    expect(attempt.result.status, attempt.result.stderr).toBe(1);
    expect(attempt.result.stdout).toBe('');
    expect(attempt.result.stderr).toBe('Rollback release has no supported Node runtime declaration.\n');
    expect(attempt.currentTarget()).toBe(attempt.rollbackDir);
    expect(attempt.mvCalls()).toEqual([]);
    expect(attempt.pm2Calls()).toEqual([]);
    expect(attempt.node20Pm2Calls()).toEqual([]);
  });

  it('does not report rollback success if current drifts while the target release starts', () => {
    const attempt = runCandidate({ rollbackMode: true, currentLinkDrift: true });

    expect(attempt.result.status, attempt.result.stderr).toBe(1);
    expect(attempt.result.stderr).toContain('Current release changed during rollback.');
    expectRollbackReceipt(attempt.result.stderr, 'failed', 1, 'passed');
    expect(attempt.currentTarget()).toBe(attempt.releaseDir);
  });

  it('requires the protected runtime secrets before rollback mutation without printing their values', () => {
    const attempt = runCandidate({ rollbackMode: true, secretsUnavailable: true });

    expect(attempt.result.status, attempt.result.stderr).toBe(1);
    expect(attempt.result.stderr).toContain('Production secrets file is unavailable.');
    expectRollbackReceipt(attempt.result.stderr, 'failed', 1, 'not-needed');
    expect(attempt.currentTarget()).toBe(attempt.releaseDir);
    expect(attempt.pm2Calls()).toEqual([]);
    expect(attempt.node20Pm2Calls()).toEqual([]);
  });

  it('rejects a stale current link or runtime drift before changing PM2 or current in rollback mode', () => {
    for (const [options, message] of [
      [{ rollbackMode: true, currentTarget: 'rollback' }, 'Current release does not match expected current SHA.'],
      [{ rollbackMode: true, mutableRollbackRelease: true }, 'Prepared release contains writable files.'],
      [{ rollbackMode: true, rootUid: '1000' }, 'Rollback must run as root.'],
      [{ rollbackMode: true, node24Version: 'v24.13.0' }, 'Node 24 runtime version drift.'],
      [{ rollbackMode: true, node20Version: 'v20.19.5' }, 'Node 20 runtime version drift.'],
      [{ rollbackMode: true, node20Pm2Version: '5.4.2' }, 'Node 20 PM2 version drift.'],
    ] as const) {
      const attempt = runCandidate(options);

      expect(attempt.result.status, attempt.result.stderr).toBe(1);
      expect(attempt.result.stderr).toContain(message);
      expectRollbackReceipt(attempt.result.stderr, 'failed', 1, 'not-needed');
      expect(attempt.currentTarget()).toBe(options.currentTarget === 'rollback' ? attempt.rollbackDir : attempt.releaseDir);
      expect(attempt.pm2Calls()).toEqual([]);
      expect(attempt.node20Pm2Calls()).toEqual([]);
    }
  });

  it.each([
    [{ rollbackMode: true, rollbackHealthStatus: '503' }, 'Post-success rollback health check failed.', 'failed'],
    [{ rollbackMode: true, rollbackPids: '5252,5253' }, 'Post-success rollback process identity is not stable.', 'passed'],
    [{ rollbackMode: true, rollbackProcExe: '/tmp/not-node20' }, 'Post-success rollback process identity is not stable.', 'passed'],
    [{ rollbackMode: true, rollbackProcCwd: '/tmp/not-the-old-release' }, 'Post-success rollback process identity is not stable.', 'passed'],
  ] as const)('recovers the expected-current release when rollback health or process proof fails', (options, message, recovery) => {
    const attempt = runCandidate(options);

    expect(attempt.result.status, attempt.result.stderr).toBe(1);
    expect(attempt.result.stderr).toContain(message);
    expectRollbackReceipt(attempt.result.stderr, 'failed', 1, recovery);
    expect(attempt.currentTarget()).toBe(attempt.releaseDir);
  });

  it('does not report candidate recovery as passed if current drifts while the candidate starts', () => {
    const attempt = runCandidate({ rollbackMode: true, rollbackPids: '5252,5253', recoveryCurrentLinkDrift: true });

    expect(attempt.result.status, attempt.result.stderr).toBe(1);
    expect(attempt.result.stderr).toContain('Post-success rollback process identity is not stable.');
    expectRollbackReceipt(attempt.result.stderr, 'failed', 1, 'failed');
    expect(attempt.currentTarget()).toBe(attempt.rollbackDir);
  });

  it('attempts candidate recovery and reports uncertainty when stopping the serving process fails', () => {
    const attempt = runCandidate({ rollbackMode: true, candidateDeleteFails: true });

    expect(attempt.result.status, attempt.result.stderr).toBe(43);
    expectRollbackReceipt(attempt.result.stderr, 'failed', 43, 'failed');
    expect(attempt.currentTarget()).toBe(attempt.releaseDir);
  });

  it('recovers the expected-current candidate and reports rollback failure when the old release cannot start', () => {
    const attempt = runCandidate({ rollbackMode: true, rollbackStartFails: true });

    expect(attempt.result.status, attempt.result.stderr).toBe(86);
    expectRollbackReceipt(attempt.result.stderr, 'failed', 86, 'passed');
    expect(attempt.currentTarget()).toBe(attempt.releaseDir);
    expect(attempt.pm2Calls().map((call) => call.split('|')[2])).toEqual(['delete', 'delete', 'start', 'pid', 'pid']);
    expect(attempt.node20Pm2Calls().map((call) => call.split('|')[2])).toEqual(['start']);
  });

  it('does not claim rollback success when candidate recovery cannot be verified', () => {
    const attempt = runCandidate({ rollbackMode: true, rollbackStartFails: true, candidateStartFails: true });

    expect(attempt.result.status, attempt.result.stderr).toBe(86);
    expectRollbackReceipt(attempt.result.stderr, 'failed', 86, 'failed');
    expect(attempt.currentTarget()).toBe(attempt.releaseDir);
  });

  it('switches current atomically and rolls PM2 and current back on failure', () => {
    const source = readFileSync(scriptPath, 'utf8');

    expect(source).toContain('trap rollback EXIT');
    expect(source).toContain('ln -s "$RELEASE_DIR" "$current_tmp"');
    expect(source).toContain('mv -Tf "$current_tmp" "$CURRENT_LINK"');
    expect(source).toContain('run_node24_pm2 "$RELEASE_DIR" delete "$PM2_APP"');
    expect(source).toContain('mv -Tf "$restore_tmp" "$CURRENT_LINK"');
    expect(source).toContain('run_rollback_pm2 start "$ROLLBACK_DIR/ops/pm2/ecosystem.config.cjs"');

  });

  it('runs every candidate PM2 operation through configured Node 24 with a sealed package-style symlink', () => {
    const source = readFileSync(scriptPath, 'utf8');

    expect(source).toContain('"$NODE24_BIN" "$NODE24_PM2_CLI" "$@"');
    expect(source).not.toContain(' -- pm2 "$@"');
    expect(source).toContain('HEALTH_URL="http://127.0.0.1:3000/api/health"');
    expect(source).toContain('readonly HEALTH_TIMEOUT_SECONDS="${HEALTH_TIMEOUT_SECONDS:-30}"');
    expect(source).toContain('health_deadline=$((SECONDS + HEALTH_TIMEOUT_SECONDS))');
    expect(source).toContain("die 'Loopback health check failed before readiness deadline.'");

    const attempt = runCandidate({ packageSymlink: true });

    expect(attempt.result.status, attempt.result.stderr).toBe(0);
    expect(attempt.currentTarget()).toBe(attempt.releaseDir);
    expect(attempt.poisonUsed()).toBe(false);
    expect(attempt.pm2Calls().map((call) => call.split('|')[2])).toEqual(['describe', 'delete', 'start', 'pid', 'pid']);
    for (const call of attempt.pm2Calls()) expect(call.split('|').slice(0, 2)).toEqual([attempt.node24, attempt.releaseDir]);
    expect(attempt.runuserCalls()).toContain(`--user candidate -- /usr/bin/env ACTIVATION_CONTROLLER_PID=`);
  });

  it('PM2 prestart deletes a proven present app before starting the candidate', () => {
    const attempt = runCandidate();

    expect(attempt.result.status, attempt.result.stderr).toBe(0);
    expect(attempt.result.stdout).toBe(`activation=passed release=${releaseSha}\n`);
    expect(attempt.result.stderr).toBe('');
    expect(attempt.pm2Calls().map((call) => call.split('|')[2])).toEqual(['describe', 'delete', 'start', 'pid', 'pid']);
    expect(attempt.node20Pm2Calls()).toEqual([]);
    expect(attempt.currentTarget()).toBe(attempt.releaseDir);
  });

  it('PM2 prestart skips deletion only for the exact trusted absence warning', () => {
    const attempt = runCandidate({ prestartDescribeFailure: 'absent' });

    expect(attempt.result.status, attempt.result.stderr).toBe(0);
    expect(attempt.result.stdout).toBe(`activation=passed release=${releaseSha}\n`);
    expect(attempt.result.stderr).toBe('');
    expect(attempt.pm2Calls().map((call) => call.split('|')[2])).toEqual(['describe', 'start', 'pid', 'pid']);
    expect(attempt.node20Pm2Calls()).toEqual([]);
    expect(attempt.currentTarget()).toBe(attempt.releaseDir);
  });

  it.each([
    ['unknown', 45], ['wrong-app', 46], ['mixed', 47],
  ] as const)('PM2 prestart preserves describe failure %s without deletion or start', (prestartDescribeFailure, status) => {
    const attempt = runCandidate({ prestartDescribeFailure });

    expect(attempt.result.status).toBe(status);
    expect(attempt.result.stdout).toBe('');
    expect(attempt.result.stderr).toBe('');
    expect(attempt.pm2Calls().map((call) => call.split('|')[2])).toEqual(['describe']);
    expect(attempt.node20Pm2Calls()).toEqual([]);
    expect(attempt.mvCalls()).toEqual([]);
    expect(attempt.currentTarget()).toBe(attempt.rollbackDir);
  });

  it('PM2 prestart preserves deletion failure before candidate start despite a later recovery error', () => {
    const attempt = runCandidate({ prestartDeleteFails: true, rollbackStartFails: true });

    expect(attempt.result.status).toBe(48);
    expect(attempt.result.stdout).toBe('');
    expect(attempt.result.stderr).toBe('recovery_failed_check=node24_delete\nactivation=failed; rollback=failed\n');
    expect(attempt.pm2Calls().map((call) => call.split('|')[2])).toEqual(['describe', 'delete', 'delete']);
    expect(attempt.node20Pm2Calls().map((call) => call.split('|')[2])).toEqual(['start', 'pid', 'pid']);
    expect(attempt.currentTarget()).toBe(attempt.rollbackDir);
  });

  it('PM2 prestart owns describe cancellation fixture delivery to the activation controller', () => {
    const attempt = runCandidate({ activationSignal: 'TERM', activationSignalCommand: 'describe' });
    const [target, controller] = attempt.activationSignalTarget().split('|');

    expect(controller).toMatch(/^[1-9][0-9]*$/);
    expect(target).toBe(controller);
    expect(attempt.result.status).toBe(143);
    expect(attempt.result.stdout).toBe('');
    expect(attempt.result.stderr).toBe('');
    expect(attempt.pm2Calls().every((call) => call.split('|')[2] === 'describe')).toBe(true);
    expect(attempt.node20Pm2Calls()).toEqual([]);
    expect(attempt.mvCalls()).toEqual([]);
    expect(attempt.currentTarget()).toBe(attempt.rollbackDir);
  });

  it.each(['TERM', 'INT'] as const)('PM2 prestart owns describe cancellation after %s', (activationSignal) => {
    const attempt = runCandidate({ activationSignal, activationSignalCommand: 'describe' });

    expect(attempt.result.status).toBe(activationSignal === 'TERM' ? 143 : 130);
    expect(attempt.result.stdout).toBe('');
    expect(attempt.result.stderr).toBe('');
    expect(attempt.pm2Calls().every((call) => call.split('|')[2] === 'describe')).toBe(true);
    expect(attempt.node20Pm2Calls()).toEqual([]);
    expect(attempt.mvCalls()).toEqual([]);
    expect(attempt.currentTarget()).toBe(attempt.rollbackDir);
  });

  it('suppresses configured path diagnostics from failed PM2 PID queries', () => {
    const diagnostic = 'private-node24-pm2-path=/private/configured/node24/pm2';
    const attempt = runCandidate({ pidDiagnostic: diagnostic });

    expect(attempt.result.status, attempt.result.stderr).toBe(33);
    expect(attempt.result.stdout).toBe('');
    expect(attempt.result.stderr).toBe('activation=failed; rollback=passed\n');
    expect(attempt.result.stderr).not.toContain(diagnostic);
  });

  it('rejects PM2 version drift before mutation and rejects unstable or drifted candidate processes', () => {
    const preflight = runCandidate({ pm2Version: '5.4.2' });

    expect(preflight.result.status, preflight.result.stderr).toBe(1);
    expect(preflight.result.stderr).toContain('Node 24 PM2 version drift.');
    expect(preflight.currentExists()).toBe(true);
    expect(preflight.currentTarget()).toBe(preflight.rollbackDir);
    expect(preflight.pm2Calls()).toEqual([]);

    for (const options of [
      { pm2Pids: '4242,4243' },
      { procCwd: '/tmp/not-the-candidate' },
      { procExe: '/tmp/node20' },
    ]) {
      const attempt = runCandidate(options);

      expect(attempt.result.status, attempt.result.stderr).toBe(1);
      expect(attempt.result.stderr).toContain('Candidate process identity is not stable.');
    }
  }, 15_000);

  it('rejects a current mismatch, Node 20 drift, and arithmetic health-timeout injection before mutation', () => {
    const mismatch = runCandidate({ currentTarget: 'candidate' });

    expect(mismatch.result.status, mismatch.result.stderr).toBe(1);
    expect(mismatch.result.stderr).toContain('Current release does not match declared rollback SHA.');
    expect(mismatch.currentTarget()).toBe(mismatch.releaseDir);
    expect(mismatch.pm2Calls()).toEqual([]);

    for (const [options, message] of [
      [{ node20Path: '/tmp/not-node20' }, 'Node 20 runtime is unavailable.'],
      [{ node20Version: 'v20.19.5' }, 'Node 20 runtime version drift.'],
      [{ node20Pm2Version: '5.4.2' }, 'Node 20 PM2 version drift.'],
      [{ healthTimeout: 'x[$(node)]' }, 'Health timeout is invalid.'],
    ] as const) {
      const attempt = runCandidate(options);

      expect(attempt.result.status, attempt.result.stderr).toBe(1);
      expect(attempt.result.stderr).toBe(`${message}\n`);
      expect(attempt.poisonUsed()).toBe(false);
      expect(attempt.currentTarget()).toBe(attempt.rollbackDir);
      expect(attempt.pm2Calls()).toEqual([]);
    }
  });

  it('recovers a failed candidate through only the declared Node 20 runtime', () => {
    const attempt = runCandidate({ candidateStartFails: true });

    expect(attempt.result.status, attempt.result.stderr).toBe(42);
    expect(attempt.result.stderr).toBe('activation=failed; rollback=passed\n');
    expect(attempt.currentTarget()).toBe(attempt.rollbackDir);
    expect(attempt.poisonUsed()).toBe(false);
    expect(attempt.pm2Calls().map((call) => call.split('|')[2])).toEqual(['describe', 'delete', 'start', 'delete']);
    expect(attempt.node20Pm2Calls().map((call) => call.split('|')[2])).toEqual(['start', 'pid', 'pid']);
    for (const call of attempt.node20Pm2Calls()) expect(call.split('|').slice(0, 2)).toEqual([attempt.node20, attempt.rollbackDir]);
  });

  it.each(['TERM', 'INT'] as const)('reaps an active PM2 child and restores the declared Node 20 rollback after %s', (activationSignal) => {
    const attempt = runCandidate({ activationSignal });

    expect(attempt.result.status, attempt.result.stderr).not.toBe(0);
    expect(attempt.currentTarget()).toBe(attempt.rollbackDir);
    expect(attempt.result.stderr).toBe('activation=failed; rollback=passed\n');
    expect(attempt.result.stderr.match(/activation=failed; rollback=passed/g)).toHaveLength(1);
    expect(attempt.node20Pm2Calls().map((call) => call.split('|')[2])).toEqual(['start', 'pid', 'pid']);
    for (const call of attempt.node20Pm2Calls()) expect(call.split('|').slice(0, 2)).toEqual([attempt.node20, attempt.rollbackDir]);
  });

  it('pins legacy bare-node app selection only inside the Node20 command environment', () => {
    const root = mkdtempSync(join(tmpdir(), 'botanica-legacy-interpreter-'));
    temporaryDirectories.push(root);
    const node20Directory = join(root, 'node20');
    const ambientDirectory = join(root, 'ambient');
    mkdirSync(node20Directory);
    mkdirSync(ambientDirectory);
    // PM2 5.4.3 defaults legacy JS apps to bare node and spawns with caller env.
    command(node20Directory, 'node', `
      if [ "$1" = legacy-cli ]; then printf 'cli=node20\\n'; exec node legacy-app; fi
      printf 'app=node20\\n'
    `);
    command(ambientDirectory, 'node', `printf 'app=wrong-node\\n'`);
    command(root, 'node24', `printf 'node24_path=%s\\n' "$PATH"`);
    command(ambientDirectory, 'runuser', `while [ "$1" != -- ]; do shift; done; shift; exec "$@"`);
    const source = readFileSync(scriptPath, 'utf8');
    const wrappers = [24, 20].map((runtime) => source.match(new RegExp(`run_node${runtime}_pm2\\(\\) \\{[\\s\\S]*?\\n\\}`))?.[0]);
    wrappers.forEach((wrapper) => expect(wrapper).toBeDefined());
    const incomingPath = `${ambientDirectory}:/usr/bin:/bin`;
    const result = spawnSync('/bin/bash', ['-c', `${wrappers.join('\n')}
      run_node20_pm2 synthetic-rollback start
      printf 'caller_path=%s\\n' "$PATH"
      run_node24_pm2 synthetic-candidate start
    `], { encoding: 'utf8', env: {
      NODE_ENV: 'test', PATH: incomingPath, NODE20_BIN: join(node20Directory, 'node'),
      NODE20_PM2_CLI: 'legacy-cli', NODE24_BIN: join(root, 'node24'), NODE24_PM2_CLI: 'candidate-cli',
      PM2_RUN_AS: 'synthetic', PM2_HOME: root,
    } });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`cli=node20\napp=node20\ncaller_path=${incomingPath}\nnode24_path=${incomingPath}\n`);
    expect(result.stderr).toBe('');
  });

  it('resets failed poll metadata between candidate and rollback waits without extra polls', () => {
    const helper = readFileSync(scriptPath, 'utf8').match(/wait_for_health\(\) \{[\s\S]*?\n\}/)?.[0];
    expect(helper).toBeDefined();
    const result = spawnSync('/bin/bash', ['-c', `${helper}
      HEALTH_TIMEOUT_SECONDS=0; HEALTH_URL=synthetic; HEALTH_RETRY_INTERVAL_SECONDS=0
      curl() { printf 503; }; wait_for_health || :
      printf '%s:%s\\n' "$last_failed_health_http" "$last_failed_health_poll_status"
      curl() { printf 200; }; wait_for_health
      printf '%s:%s\\n' "$last_failed_health_http" "$last_failed_health_poll_status"
    `], { encoding: 'utf8', env: { NODE_ENV: 'test', PATH: '/usr/bin:/bin' } });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('503:1\nunknown:unknown\n');
    expect(result.stderr).toBe('');
  });

  const healthProbeCases: [CandidateOptions, string, number][] = [
    [{ rollbackHealthStatus: '503', candidateStartFails: false }, '503:1:true', 1],
    [{ rollbackHealthStatus: '000', curlExit: '7' }, '000:7:true', 42],
    [{ rollbackHealthStatus: 'private-sentinel', curlExit: '28' }, 'unknown:28:true', 42],
    [{ rollbackHealthStatus: '503', activationSignal: 'TERM', rollbackPids: '5252,5253' }, '503:1:false', 143],
  ];
  it.each(healthProbeCases)('retains the failed compound poll and later identity (%j)', (options, probe, status) => {
    const attempt = runCandidate({ candidateStartFails: true, ...options });
    expect(attempt.result.status).toBe(status);
    const originalError = status === 1 ? 'Loopback health check failed before readiness deadline.\n' : '';
    expect(attempt.result.stderr).toBe(`${originalError}recovery_health_probe=${probe}\nrecovery_failed_check=health\nactivation=failed; rollback=failed\n`);
    expect(attempt.result.stdout).toBe('');
    expect(attempt.result.stderr).not.toContain('private-sentinel');
  });

  const recoveryFailureCases: [string, CandidateOptions][] = [
    ['node24_delete', { candidateDeleteFails: true }],
    ['link_restore', { rollbackLinkRestoreFails: true }],
    ['node20_start', { rollbackStartFails: true }],
    ['health', { rollbackHealthStatus: '503' }],
    ['process_identity', { rollbackPids: '5252,5253' }],
    ['process_identity', { rollbackProcExe: '/private/not-node20' }],
    ['process_identity', { rollbackProcCwd: '/private/not-rollback' }],
    ['node24_delete', { candidateDeleteFails: true, rollbackLinkRestoreFails: true, rollbackStartFails: true, rollbackHealthStatus: '503', rollbackPids: '5252,5253' }],
    ['link_restore', { rollbackLinkRestoreFails: true, rollbackStartFails: true, rollbackHealthStatus: '503' }],
    ['node20_start', { rollbackStartFails: true, rollbackHealthStatus: '503', rollbackPids: '5252,5253' }],
    ['health', { rollbackHealthStatus: '503', rollbackPids: '5252,5253' }],
  ];

  it.each(recoveryFailureCases)('D6 attributes only the first failed recovery check: %s (%j)', (label, options) => {
    const attempt = runCandidate({ candidateStartFails: true, ...options });

    expect(attempt.result.status).toBe(42);
    expect(attempt.result.stdout).toBe('');
    const probe = options.rollbackHealthStatus ? `recovery_health_probe=503:1:${options.rollbackPids ? 'false' : 'true'}\n` : '';
    expect(attempt.result.stderr).toBe(`${probe}recovery_failed_check=${label}\nactivation=failed; rollback=failed\n`);
    expect(attempt.currentTarget()).toBe(options.rollbackLinkRestoreFails ? attempt.releaseDir : attempt.rollbackDir);
    expect(attempt.node20Pm2Calls().map((call) => call.split('|')[2])).toEqual(['start', 'pid', 'pid']);
    expect(attempt.result.stderr).not.toContain('/private/');
  });

  it('D6 preserves TERM status when recovery also fails', () => {
    const attempt = runCandidate({ activationSignal: 'TERM', candidateDeleteFails: true });

    expect(attempt.result.status).toBe(143);
    expect(attempt.result.stderr).toBe('recovery_failed_check=node24_delete\nactivation=failed; rollback=failed\n');
    expect(attempt.currentTarget()).toBe(attempt.rollbackDir);
  });

  it('D6 emits no failure label for successful recovery and preserves the original status', () => {
    const attempt = runCandidate({ candidateStartFails: true });

    expect(attempt.result.status).toBe(42);
    expect(attempt.result.stderr).toBe('activation=failed; rollback=passed\n');
    expect(attempt.result.stdout).toBe('');
    expect(attempt.currentTarget()).toBe(attempt.rollbackDir);
  });

  it('reports rollback-link restoration failure without hiding the candidate failure', () => {
    const attempt = runCandidate({ candidateStartFails: true, rollbackLinkRestoreFails: true });

    expect(attempt.result.status, attempt.result.stderr).toBe(42);
    expect(attempt.result.stderr).toBe('recovery_failed_check=link_restore\nactivation=failed; rollback=failed\n');
    expect(attempt.currentTarget()).toBe(attempt.releaseDir);
    expect(attempt.mvCalls().some((call) => call.includes('/.current.rollback.'))).toBe(true);
  });

  it('reports failed recovery when stop, start, health, or rollback process identity verification fails', () => {
    for (const [label, options] of [
      ['node24_delete', { candidateDeleteFails: true }],
      ['node20_start', { rollbackStartFails: true }],
      ['health', { rollbackHealthStatus: '503' }],
      ['process_identity', { rollbackPids: '5252,5253' }],
      ['process_identity', { rollbackProcExe: '/tmp/not-node20' }],
      ['process_identity', { rollbackProcCwd: '/tmp/not-the-rollback' }],
    ] satisfies [string, CandidateOptions][]) {
      const attempt = runCandidate({ candidateStartFails: true, ...options });

      expect(attempt.result.status, attempt.result.stderr).toBe(42);
      const probe = options.rollbackHealthStatus ? 'recovery_health_probe=503:1:true\n' : '';
      expect(attempt.result.stderr).toBe(`${probe}recovery_failed_check=${label}\nactivation=failed; rollback=failed\n`);
      expect(attempt.currentTarget()).toBe(attempt.rollbackDir);
    }
  }, 15_000);
});
