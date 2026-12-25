import { launch } from "../../src/index.ts";

const [config, account, secrets, ...argv] = process.argv.slice(2);
launch(JSON.parse(config!), { account: account!, secrets: JSON.parse(secrets!) }, argv);
