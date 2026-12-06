import type { EvalDef } from "../lib/types";
import { e01 } from "./e01-ingestion";
import { e02 } from "./e02-style-extraction";
import { e03 } from "./e03-structure";
import { e04 } from "./e04-style";
import { e05 } from "./e05-grounding";
import { e06 } from "./e06-key";
import { e07 } from "./e07-print";
import { e08 } from "./e08-reading";
import { e09 } from "./e09-grading";
import { e10 } from "./e10-trust";
import { e11 } from "./e11-timer";
import { pendingGates } from "./pending";
import { reported } from "./reported";

const byId = (a: EvalDef, b: EvalDef) => Number(a.id.slice(1)) - Number(b.id.slice(1));

const gates = [e01, e02, e03, e04, e05, e06, e07, e08, e09, e10, e11, ...pendingGates.filter((e) => e.kind === "gate")].sort(byId);

export const EVALS: EvalDef[] = [...gates, ...reported];
