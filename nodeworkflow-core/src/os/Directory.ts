import * as path from "path"
import { readdirSync } from "fs";

export const Directory = (initialDirectory: string = process.cwd()): {
  getDirectory: () => string;
  setDirectory: (newDirectory: string) => void;
  changeDirectory: (relativePath: string) => void;
  listFiles: (directoryPath?: string) => void
} => {
  let currentDirectory = initialDirectory;

  const getDirectory = (): string => currentDirectory;

  const setDirectory = (newDirectory: string): void => {
    currentDirectory = newDirectory;
    console.log(`Current directory changed to: ${currentDirectory}`);
  };

  const changeDirectory = (relativePath: string): void => {
    const newPath = path.resolve(currentDirectory, relativePath);
    setDirectory(newPath);
  };

  const listFiles = (directoryPath: string = currentDirectory): void => {
    try {
      const files = readdirSync(directoryPath);
      console.log(`Files in ${directoryPath}:`);
      files.forEach(file => {
        console.log(file);
      });
    } catch (error) {
      console.error("Error reading directory:", error);
    }
  }

  return { getDirectory, setDirectory, changeDirectory, listFiles };
}
