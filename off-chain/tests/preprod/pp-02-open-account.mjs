import { withCaseEvidence } from "./evidence-case.mjs";
import { runDeployment } from "./deployment.mjs";

await withCaseEvidence("PP-02", (args) => runDeployment("PP-02", args));
