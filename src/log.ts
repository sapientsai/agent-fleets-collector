import { createDirectConsoleLogger } from "functype-log"

/**
 * What the program says about its own work. Each note goes to stderr as `fleet-collect: …`, whatever its level, because stdout holds
 * the answer. Pass one string: metadata would be printed before it.
 */
export const log = createDirectConsoleLogger({ prefix: "fleet-collect:", stream: "stderr" })
