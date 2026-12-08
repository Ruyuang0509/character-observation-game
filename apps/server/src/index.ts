export {
  createServer,
  reconstructLegacyPendingDecisions,
  type CogServer,
  type ServerClock,
  type ServerOptions,
} from "./server.js";
export type { DatabaseMigrationHooks } from "./database.js";

export const serverMilestone = 3;
