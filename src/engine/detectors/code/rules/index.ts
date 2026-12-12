import type { CodeRule } from "../model";
import { configRules } from "./config";
import { injectionRules } from "./injection";
import { webRules } from "./web";

export const codeRules: CodeRule[] = [...injectionRules, ...webRules, ...configRules];
