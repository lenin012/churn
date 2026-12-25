// A stand-in daemon: starts a terminal, holds both kinds of event subscriber, then waits to be killed.
import { spawn } from 'node:child_process';
import { connect, events } from '../../src/hc.ts';

const [name, run] = process.argv.slice(2);
const labels = { 'sf.spike': 'hc-driver', 'sf.run': run };
const hc = connect();
const terminal = await hc.run({ argv: ['sh', '-c', 'sleep 30'], name, cwd: process.cwd(), labels });
const subscription = events(labels, new AbortController().signal);
await subscription.next();
const cli = spawn('hc', ['events', '--json', '--label', `sf.run=${run}`], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((resolve) => cli.stdout.once('data', resolve));
console.log(JSON.stringify({ address: terminal.address, cliEventsPid: cli.pid }));
for await (const _ of subscription);
