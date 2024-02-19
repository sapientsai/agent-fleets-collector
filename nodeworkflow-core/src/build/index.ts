import Docker from "dockerode"
import path from "path"

const docker = new Docker({ socketPath: "/var/run/docker.sock" })
const buildPath = path.resolve(__dirname, "path/to/your/Dockerfile/directory")

export const buildImage = async () => {
  try {
    const stream = await docker.buildImage(
      {
        context: buildPath,
        src: ["Dockerfile", "package.json", "package-lock.json", "index.js" /* other source files */],
      },
      {
        t: "your-image-name:tag", // Tag for your image
      },
    )

    stream.on("data", (data) => {
      process.stdout.write(data.toString())
    })

    stream.on("end", () => {
      console.log("Image build completed")
    })
  } catch (error) {
    console.error("Error building image:", error)
  }
}
