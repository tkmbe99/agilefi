import { withCaseEvidence } from "./evidence-case.mjs";
import { runDeployment } from "./deployment.mjs";

await withCaseEvidence("PP-03", (args) => runDeployment("PP-03", args));
