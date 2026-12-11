import { withCaseEvidence } from "./evidence-case.mjs";
import { runDeployment } from "./deployment.mjs";

await withCaseEvidence("PP-01", (args) => runDeployment("PP-01", args));
