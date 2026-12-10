import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

const scriptPath = resolve(process.cwd(), 'ops/scripts/node24-systemd-rehearsal.sh');
const candidateSha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const rollbackSha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const transactionId = 'gha-123-1';
const temporaryDirectories: string[] = [];

function temporaryDirectory() {
  const directory = mkdtempSync(join(tmpdir(), 'botanica-systemd-rehearsal-'));
  temporaryDirectories.push(directory);
  return directory;
}

function executable(path: string, source: string) {
  writeFileSync(path, `#!/usr/bin/env bash\n${source}`);
  chmodSync(path, 0o755);
}

function run(scenario: 'positive' | 'health-failure' | 'interruption', overrides: Record<string, string> = {}) {
  const root = temporaryDirectory();
  const appRoot = join(root, 'app');
  const rollbackDir = join(appRoot, 'releases', rollbackSha);
  const marker = join(root, 'disposable.marker');
  const calls = join(root, 'calls');
  const childLog = join(root, 'child-log');
  const fakeBin = join(root, 'bin');
  const handoff = join(root, 'handoff-release.sh');

  mkdirSync(join(rollbackDir, 'ops', 'pm2'), { recursive: true });
  mkdirSync(join(appRoot, 'config'), { recursive: true });
  mkdirSync(join(appRoot, 'ops', 'scripts'), { recursive: true });
  mkdirSync(fakeBin);
  writeFileSync(join(rollbackDir, 'ops', 'pm2', 'ecosystem.config.cjs'), 'module.exports = {};\n');
  chmodSync(rollbackDir, 0o555);
  chmodSync(join(rollbackDir, 'ops'), 0o555);
  chmodSync(join(rollbackDir, 'ops', 'pm2'), 0o555);
  symlinkSync(rollbackDir, join(appRoot, 'current'));
  writeFileSync(marker, `${transactionId}\n`);
  chmodSync(marker, 0o400);
  writeFileSync(join(appRoot, 'config', 'node24-runtime.conf'), [
    'NODE24_BIN=/opt/node24/bin/node',
    'NODE24_VERSION=v24.20.0',
    'NODE24_NPM_CLI=/opt/node24/lib/node_modules/npm/bin/npm-cli.js',
    'NODE24_NPM_VERSION=11.11.0',
    'NODE20_BIN=/opt/node20/bin/node',
    'NODE20_VERSION=v20.20.0',
    'NODE20_PM2_CLI=/opt/pm2/node_modules/pm2/lib/binaries/CLI.js',
    'NODE20_PM2_VERSION=5.4.3',
    'NODE24_PM2_CLI=/opt/pm2/node_modules/pm2/lib/binaries/CLI.js',
    'NODE24_PM2_VERSION=5.4.3',
    'PM2_RUN_AS=botanica-rehearsal',
    'PM2_HOME=/srv/botanica-ob/.pm2',
    '',
  ].join('\n'));

  executable(join(fakeBin, 'curl'), "printf '200'");
  executable(join(fakeBin, 'git'), 'exit 0');
  executable(join(fakeBin, 'systemd-detect-virt'), "printf 'microsoft\\n'");
  executable(handoff, `
    printf 'handoff:%s\\n' "$RELEASE_SHA" >> "$REHEARSAL_CALLS"
    release="$REMOTE_APP_ROOT/releases/$RELEASE_SHA"
    trusted="$REMOTE_APP_ROOT/ops/scripts/activate-pm2-release.sh"
    mkdir -p "$release/ops/scripts"
    printf '#!/usr/bin/env bash\\nexit 99\\n' > "$release/ops/scripts/activate-pm2-release.sh"
    cat > "$trusted" <<'SCRIPT'
#!/usr/bin/env bash
set -u
candidate="$1"
rollback="$2"
candidate_dir="$REHEARSAL_APP_ROOT/releases/$candidate"
rollback_dir="$REHEARSAL_APP_ROOT/releases/$rollback"
printf 'activate:%s:%s:%s\\n' "$REHEARSAL_SCENARIO" "$candidate" "$rollback" >> "$REHEARSAL_CALLS"
if [[ \${FAKE_ACTIVATION_MODE:-} == require-runuser-path && "$PATH" != "$REHEARSAL_TEST_BIN:/usr/sbin:/usr/bin:/bin" ]]; then exit 1; fi
if [[ \${FAKE_ACTIVATION_MODE:-} == slow ]]; then trap 'printf "terminated\\n" >> "$REHEARSAL_CALLS"; exit 143' TERM; sleep 30; fi
restore() {
  ln -sfnT "$rollback_dir" "$REHEARSAL_APP_ROOT/current"
  if [[ \${FAKE_RECOVERY_OUTPUT+x} ]]; then printf '%s' "$FAKE_RECOVERY_OUTPUT" >&2; else printf 'activation=failed; rollback=passed\\n' >&2; fi
  if [[ \${FAKE_REMOVE_CHILD_LOG:-} == 1 ]]; then rm -f -- "$REHEARSAL_CHILD_LOG"; fi
}
case "$REHEARSAL_SCENARIO" in
  health-failure) trap restore EXIT ;;
  interruption)
    (
      trap 'printf "interruption-child=terminated\\n" >> "$REHEARSAL_CALLS"; exit 0' TERM INT
      printf 'interruption-child=ready\\n' >> "$REHEARSAL_CALLS"
      sleep 1
    ) &
    child_pid=$!
    until grep -Fx 'interruption-child=ready' "$REHEARSAL_CALLS" >/dev/null 2>&1; do sleep 0.01; done
    trap 'exit 1' TERM INT
    trap restore EXIT
    ;;
esac
if [[ \${FAKE_ACTIVATION_MODE:-} == publication-barrier ]]; then
  mkfifo "$REHEARSAL_APP_ROOT/publication-barrier"
  exec 9<> "$REHEARSAL_APP_ROOT/publication-barrier"
  printf 'publication-barrier=ready\\n' >> "$REHEARSAL_CALLS"
fi
ln -sfnT "$candidate_dir" "$REHEARSAL_APP_ROOT/current"
if [[ \${FAKE_ACTIVATION_MODE:-} == publication-barrier ]]; then
  # No writer releases this FIFO: only driver TERM may complete activation.
  # A missing signal expires without a success receipt or a blocked fixture.
  read -r -t 5 -u 9 || { trap - EXIT; exit 98; }
  exit 99
fi
case "$REHEARSAL_SCENARIO" in
  positive) exit 0 ;;
  health-failure)
    (cd "$candidate_dir" && sleep 30) &
    wait $!
    exit "\${FAKE_CHILD_STATUS:-1}"
    ;;
  interruption)
    while :; do sleep 1; done
    ;;
esac
SCRIPT
    chmod 555 "$trusted" "$release/ops/scripts/activate-pm2-release.sh"
    chmod -R a-w "$release"
  `);

  const result = spawnSync('/usr/bin/unshare', ['-Ur', '/bin/bash', scriptPath, scenario, candidateSha, rollbackSha, transactionId], {
    encoding: 'utf8',
    env: {
      NODE_ENV: 'test', PATH: `${fakeBin}:/usr/bin:/bin`,
      REHEARSAL_APP_ROOT: appRoot,
      REHEARSAL_CALLS: calls,
      REHEARSAL_CHILD_LOG: childLog,
      REHEARSAL_HANDOFF_SCRIPT: handoff,
      REHEARSAL_MARKER: marker,
      REHEARSAL_PID1: 'systemd',
      REHEARSAL_TEST_BIN: fakeBin,
      REHEARSAL_VIRTUALIZATION: 'microsoft',
      SECRET_SENTINEL: 'must-not-appear',
      ...overrides,
    },
  });

  return {
    appRoot,
    calls: existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean) : [],
    result,
  };
}

afterEach(() => temporaryDirectories.splice(0).forEach((directory) => {
  spawnSync('/bin/chmod', ['-R', 'u+w', directory]);
  rmSync(directory, { recursive: true, force: true });
}));

function expectRecoveryDiagnostic(attempt: ReturnType<typeof run>, fields: string) {
  const line = `rehearsal=failed stage=recovery-output ${fields} recovery_http=unknown recovery_poll_status=unknown recovery_identity=unknown`;
  expect(attempt.result.status).toBe(1);
  expect(attempt.result.stderr).toBe(`${line}\n`);
  expect(line).toMatch(/^[\x20-\x7e]+$/);
  expect(line.length).toBeLessThanOrEqual(512);
  expect(line).not.toMatch(/secret|mongodb|localhost|username|password|\/srv\/|environment=/i);
}

describe('disposable Node 24 systemd rehearsal', () => {
  it.each(['positive', 'health-failure', 'interruption'] as const)('executes the real ordered boundary for %s', (scenario) => {
    const attempt = run(scenario);

    expect(attempt.result.status, attempt.result.stderr).toBe(0);
    expect(attempt.calls).toEqual([
      `handoff:${candidateSha}`,
      `activate:${scenario}:${candidateSha}:${rollbackSha}`,
      ...(scenario === 'interruption' ? ['interruption-child=ready'] : []),
    ]);
    if (scenario === 'interruption') expect(attempt.calls).not.toContain('interruption-child=terminated');
    expect(attempt.result.stderr).not.toContain('must-not-appear');
    expect(attempt.result.stderr).toContain(`rehearsal=passed transaction=${transactionId} scenario=${scenario}`);
    expect(attempt.result.stderr).toContain('final_executable_identity=true final_cwd_identity=true');
    expect(readlinkSync(join(attempt.appRoot, 'current'))).toBe(
      scenario === 'positive'
        ? join(attempt.appRoot, 'releases', candidateSha)
        : join(attempt.appRoot, 'releases', rollbackSha),
    );
  });

  it('recovers when TERM arrives at the held publication boundary', () => {
    const attempt = run('interruption', { FAKE_ACTIVATION_MODE: 'publication-barrier' });

    expect(attempt.calls).toContain('publication-barrier=ready');
    expect(attempt.result.status, attempt.result.stderr).toBe(0);
    expect(attempt.result.stderr).toContain(`rehearsal=passed transaction=${transactionId} scenario=interruption`);
    expect(attempt.result.stderr).toContain('activation=failed-as-planned');
    expect(attempt.result.stderr).toContain('final_executable_identity=true final_cwd_identity=true health=200 rollback_result=passed');
    expect(attempt.result.stderr).not.toContain('must-not-appear');
    expect(readlinkSync(join(attempt.appRoot, 'current'))).toBe(join(attempt.appRoot, 'releases', rollbackSha));
  });

  it.each([
    ['malformed candidate', 'bad', rollbackSha],
    ['uppercase candidate', 'A'.repeat(40), rollbackSha],
    ['matching releases', rollbackSha, rollbackSha],
  ])('rejects %s before handoff', (_case, candidate, rollback) => {
    const result = spawnSync('/usr/bin/unshare', ['-Ur', '/bin/bash', scriptPath, 'positive', candidate, rollback, transactionId], {
      encoding: 'utf8',
      env: { NODE_ENV: 'test', PATH: '/usr/bin:/bin', REHEARSAL_PID1: 'systemd', REHEARSAL_VIRTUALIZATION: 'microsoft' },
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('stage=input');
    expect(result.stderr).not.toContain('rm:');
  });

  it('rejects test overrides outside an unprivileged user namespace', () => {
    const result = spawnSync('/bin/bash', [scriptPath, 'positive', candidateSha, rollbackSha, transactionId], {
      encoding: 'utf8',
      env: { NODE_ENV: 'test', PATH: '/usr/bin:/bin', REHEARSAL_APP_ROOT: temporaryDirectory() },
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toBe('rehearsal=failed stage=environment\n');
  });

  it('provides the system runuser directory to activation', () => {
    const attempt = run('positive', { FAKE_ACTIVATION_MODE: 'require-runuser-path' });

    expect(attempt.result.status, attempt.result.stderr).toBe(0);
  });

  it('terminates and reaps an activation that never switches the release link', () => {
    const attempt = run('health-failure', { FAKE_ACTIVATION_MODE: 'slow', REHEARSAL_WAIT_ATTEMPTS: '2' });

    expect(attempt.result.status).not.toBe(0);
    expect(attempt.result.stderr).toBe('rehearsal=failed stage=activation\n');
    expect(attempt.calls.at(-1)).toBe('terminated');
  });

  it('rejects a non-systemd or WSL environment before handoff', () => {
    const attempt = run('positive', { REHEARSAL_PID1: 'init', REHEARSAL_VIRTUALIZATION: 'wsl' });

    expect(attempt.result.status).not.toBe(0);
    expect(attempt.result.stderr).toContain('stage=environment');
    expect(attempt.calls).toEqual([]);
  });

  describe('recovery-output diagnostics', () => {
    const probeCases: [string, string][] = [
      ['503:1:true\n', '503 1 true'], ['000:7:false\n', '000 7 false'],
      ['unknown:28:true\n', 'unknown 28 true'], ['200:255:false\n', '200 255 false'],
      ['503:256:true\n', 'unknown unknown unknown'], ['099:1:true\n', 'unknown unknown unknown'],
      ['503:01:true\n', 'unknown unknown unknown'], ['503:1:private-sentinel\n', 'unknown unknown unknown'],
      ['503:1:true extra\n', 'unknown unknown unknown'], ['503:1:true', 'unknown unknown unknown'],
      ['503:1:true\r\n', 'unknown unknown unknown'], ['503:1:true\nactivation=failed; rollback=failed\n', 'unknown unknown unknown'],
      ['503:1:true\nrecovery_failed_check=health\n', 'unknown unknown unknown'],
      ['503:1:true\nrecovery_health_probe=503:1:true\n', 'unknown unknown unknown'],
      [`503:1:true\n${'x'.repeat(70_000)}\n`, 'unknown unknown unknown'],
    ];
    it.each(probeCases)('decodes only one complete bounded health tuple (%s)', (tuple, expected) => {
      const attempt = run('health-failure', { FAKE_CHILD_STATUS: '23',
        FAKE_RECOVERY_OUTPUT: `recovery_failed_check=health\nactivation=failed; rollback=failed\nrecovery_health_probe=${tuple}` });
      const [http, status, identity] = expected.split(' ');
      expect(attempt.result.status).toBe(1);
      expect(attempt.result.stderr).toMatch(new RegExp(` recovery_http=${http} recovery_poll_status=${status} recovery_identity=${identity}\\n$`));
      expect(attempt.result.stderr).toContain('child_status=23');
      expect(attempt.result.stdout).toBe('');
      expect(attempt.result.stderr).not.toMatch(/private-sentinel|secret|mongodb|localhost|username|password|\/srv\/|environment=/i);
      expect(attempt.result.stderr.length).toBeLessThanOrEqual(512);
      expect(existsSync(join(attempt.appRoot, '..', 'child-log'))).toBe(false);
    });
    it.each(['node24_delete', 'link_restore', 'node20_start', 'node24_start', 'health', 'process_identity'])('D6 maps the exact fixed recovery label %s without exposing child output', (label) => {
      const attempt = run('health-failure', {
        FAKE_RECOVERY_OUTPUT: `recovery_failed_check=${label}\nactivation=failed; rollback=failed\nsecret=must-not-appear mongodb://localhost /srv/private\n`,
        FAKE_CHILD_STATUS: '42',
      });

      expectRecoveryDiagnostic(attempt, `child_status=42 reported_rollback=failed error_code=recovery_${label}_failed`);
      expect(attempt.result.stdout).toBe('');
      expect(existsSync(join(attempt.appRoot, '..', 'child-log'))).toBe(false);
    });

    it.each([
      ['missing', '', 'failed'],
      ['duplicate', 'recovery_failed_check=health\nrecovery_failed_check=health\n', 'failed'],
      ['conflicting labels', 'recovery_failed_check=health\nrecovery_failed_check=node20_start\n', 'failed'],
      ['unknown value', 'recovery_failed_check=private-command\n', 'failed'],
      ['malformed', 'recovery_failed_check=health \n', 'failed'],
      ['prefixed', 'private recovery_failed_check=health\n', 'failed'],
      ['unsafe', 'recovery_failed_check=/srv/private mongodb://password\n', 'failed'],
      ['valid plus malformed', 'recovery_failed_check=health\nrecovery_failed_check=health extra\n', 'failed'],
      ['conflicting old diagnostic', 'recovery_failed_check=health\nPost-success rollback health check failed.\n', 'failed'],
      ['control', 'recovery_failed_check=health\r\n', 'unrecognized'],
      ['oversized', `recovery_failed_check=health\n${'x'.repeat(70_000)}\n`, 'unrecognized'],
    ])('D6 keeps %s recovery attribution unknown', (_case, labels, receipt) => {
      const attempt = run('health-failure', {
        FAKE_RECOVERY_OUTPUT: `${labels}activation=failed; rollback=failed\n`,
        FAKE_CHILD_STATUS: '42',
      });

      expectRecoveryDiagnostic(attempt, `child_status=42 reported_rollback=${receipt} error_code=unknown`);
      expect(attempt.result.stdout).toBe('');
    });
    it.each([
      ['missing receipt', '', 'absent'],
      ['malformed receipt', 'activation=failed; rollback=failed \n', 'unrecognized'],
      ['duplicate receipt', 'activation=failed; rollback=failed\nactivation=failed; rollback=failed\n', 'failed'],
      ['conflicting receipt', 'activation=failed; rollback=failed\nactivation=failed; rollback=invalid\n', 'unrecognized'],
    ])('D6 rejects label attribution with %s', (_case, receipts, classification) => {
      const attempt = run('health-failure', {
        FAKE_RECOVERY_OUTPUT: `recovery_failed_check=health\n${receipts}`,
        FAKE_CHILD_STATUS: '42',
      });

      expectRecoveryDiagnostic(attempt, `child_status=42 reported_rollback=${classification} error_code=unknown`);
    });

    it('reports the waited child status, failed receipt, and exact safe producer code', () => {
      const attempt = run('health-failure', {
        FAKE_RECOVERY_OUTPUT: [
          'Post-success rollback health check failed.',
          'activation=failed; rollback=failed',
          'secret=must-not-appear mongodb://localhost:27017 /srv/private username=password',
          '',
        ].join('\n'),
        FAKE_CHILD_STATUS: '23',
      });

      expectRecoveryDiagnostic(attempt, 'child_status=23 reported_rollback=failed error_code=post_success_rollback_health_failed');
    });

    it.each([
      ['absent receipt', 'private diagnostic output\n', 'absent'],
      ['malformed receipt', 'activation=failed; rollback=failed \n', 'unrecognized'],
    ])('classifies an %s without exposing child output', (_case, output, receipt) => {
      const attempt = run('health-failure', {
        FAKE_RECOVERY_OUTPUT: output,
        FAKE_CHILD_STATUS: '7',
      });

      expectRecoveryDiagnostic(attempt, `child_status=7 reported_rollback=${receipt} error_code=unknown`);
      expect(attempt.result.stderr).not.toContain('private diagnostic output');
    });

    it('rejects CR and control bytes instead of normalizing an exact receipt', () => {
      const attempt = run('health-failure', {
        FAKE_RECOVERY_OUTPUT: 'activation=failed; rollback=passed\r\npassword=private\x01\n',
        FAKE_CHILD_STATUS: '11',
      });

      expectRecoveryDiagnostic(attempt, 'child_status=11 reported_rollback=unrecognized error_code=unknown');
      expect(attempt.result.stderr).not.toContain('private');
    });

    it('fails closed when multiple known producer messages make the error ambiguous', () => {
      const attempt = run('health-failure', {
        FAKE_RECOVERY_OUTPUT: [
          'Post-success rollback health check failed.',
          'Current release does not match declared rollback SHA.',
          '',
        ].join('\n'),
        FAKE_CHILD_STATUS: '13',
      });

      expectRecoveryDiagnostic(attempt, 'child_status=13 reported_rollback=absent error_code=unknown');
    });

    it('bounds oversized child output and uses unknown classifications', () => {
      const attempt = run('health-failure', {
        FAKE_RECOVERY_OUTPUT: `Post-success rollback health check failed.\nactivation=failed; rollback=failed\n${'x'.repeat(70_000)}`,
        FAKE_CHILD_STATUS: '17',
      });

      expectRecoveryDiagnostic(attempt, 'child_status=17 reported_rollback=unrecognized error_code=unknown');
    });

    it('keeps a missing child log to the original single failure line', () => {
      const attempt = run('health-failure', {
        FAKE_RECOVERY_OUTPUT: 'secret must-not-appear\n',
        FAKE_REMOVE_CHILD_LOG: '1',
        FAKE_CHILD_STATUS: '19',
      });

      expectRecoveryDiagnostic(attempt, 'child_status=19 reported_rollback=absent error_code=unknown');
    });
  });
});
