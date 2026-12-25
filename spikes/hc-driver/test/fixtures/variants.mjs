// Runs inside a throwaway hc terminal, starts one sleeper per way of starting, then exits.
import { execFileSync } from 'node:child_process';

const [prefix, run] = process.argv.slice(2);
const withoutId = { ...process.env };
delete withoutId.HC_TERMINAL_ID;
const withoutHc = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('HC_')));
for (const [variant, env, flags] of [
  ['default', process.env, []],
  ['outlive', process.env, ['--outlive-parent']],
  ['noparent', process.env, ['--no-parent']],
  ['unsetid', withoutId, []],
  ['unsethc', withoutHc, []],
]) {
  execFileSync('hc', ['run', '--bg', '--json', '--no-notify', '--name', `${prefix}-${variant}`,
    '--label', 'sf.spike=hc-driver', '--label', `sf.run=${run}`, ...flags, '--', 'sleep', '30'], { env });
}
