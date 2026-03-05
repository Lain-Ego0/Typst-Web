import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit", ...options });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} 退出码 ${code}`));
    });
  });
}

function npmEnv() {
  return {
    ...process.env,
    NPM_CONFIG_CACHE: path.join(process.cwd(), ".npm-cache")
  };
}

async function ensureDeps() {
  const hasNodeModules = await fileExists(path.join(process.cwd(), "node_modules"));
  if (hasNodeModules) return;
  await run("npm", ["install"], { env: npmEnv() });
}

async function ensureTypst() {
  await run(process.execPath, ["scripts/download-typst.mjs"]);
}

async function ensureBuild() {
  const indexHtml = path.join(process.cwd(), "dist", "client", "index.html");
  if (await fileExists(indexHtml)) return;
  await run("npm", ["run", "build"], { env: npmEnv() });
}

async function main() {
  const isDev = process.argv.includes("--dev");
  const port = process.env.PORT || "5173";

  await ensureDeps();
  await ensureTypst();
  if (!isDev) await ensureBuild();

  console.log(`启动中... http://localhost:${port}`);
  const env = {
    ...process.env,
    NODE_ENV: isDev ? "development" : "production"
  };

  const args = ["server/index.mjs", isDev ? "--dev" : "--prod"];
  const child = spawn(process.execPath, args, { stdio: "inherit", env });
  child.on("exit", (code) => process.exit(code ?? 0));
}

main().catch((err) => {
  console.error(err?.stack || String(err));
  process.exit(1);
});
