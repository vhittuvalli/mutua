// Browser stand-in for Node's "fs" (aliased in next.config.ts). Tevm imports these only to load an
// optional checkpoint file from disk, which the sandbox never asks for.
export const existsSync = () => false;
export const readFileSync = (): never => {
  throw new Error("fs is not available in the browser");
};
