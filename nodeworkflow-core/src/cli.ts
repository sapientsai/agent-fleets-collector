import * as repl from "node:repl"
import { helloWorld } from "./index"

const replServer = repl.start("> ")
replServer.context.thingYouWantToBeLocal = { abc: 123 }
replServer.context.helloWorld = helloWorld
