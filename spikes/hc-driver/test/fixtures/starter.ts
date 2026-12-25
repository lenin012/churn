import { connect } from '../../src/hc.ts';

const [name, run] = process.argv.slice(2);
const hc = connect();
const terminal = await hc.run({ argv: ['sh', '-c', 'sleep 30'], name, cwd: process.cwd(), labels: { 'sf.spike': 'hc-driver', 'sf.run': run } });
console.log(terminal.address);
hc.close();
