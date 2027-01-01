import { test } from "node:test";
import { createWtStandIn } from "../support/stand-in.ts";
import { wtDriverCases } from "../support/driver-contract.ts";

for (const contract of wtDriverCases) {
  test(`stand-in: ${contract.name}`, async () => contract.run(createWtStandIn()));
}
