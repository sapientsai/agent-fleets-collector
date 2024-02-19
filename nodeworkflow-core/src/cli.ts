import * as repl from "node:repl"
import { helloWorld } from "./index"
import Docker from "dockerode"
import { buildImage } from "./build"
import { Directory } from "./os/Directory"

// Initialize Dockerode
const docker = new Docker({ socketPath: "/var/run/docker.sock" })

// Define the container configuration
const containerConfig = {
  Image: "node", // Specify the image (e.g., Node.js)
  Cmd: ["/bin/bash", "-c", "while true; do echo hello world; sleep 1; done"], // Command to run
  Tty: true, // Allocate a pseudo-TTY
  // Add other configurations like Port bindings, Volumes, Environment variables as needed
}

// Create and start the container
const createAndStartContainer = async () => {
  try {
    const container = await docker.createContainer(containerConfig)
    await container.start()
    console.log("Container started successfully")
  } catch (error) {
    console.error("Error starting container:", error)
  }
}

const pwd = Directory()
const replServer = repl.start("-> ")
replServer.context.thingYouWantToBeLocal = { abc: 123 }
replServer.context.helloWorld = helloWorld
replServer.context.build = buildImage
replServer.context.ls = pwd.listFiles
replServer.context.cd = pwd.changeDirectory
replServer.context.dir = pwd.getDirectory
replServer.context.create = createAndStartContainer
