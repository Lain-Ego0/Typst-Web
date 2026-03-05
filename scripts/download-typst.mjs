import AdmZip from "adm-zip";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const REPO = "typst/typst";
const BIN_DIR = path.join(process.cwd(), ".typst-bin");
const VERSION_FILE = path.join(BIN_DIR, "VERSION");

function isWindows() {
  return process.platform === "win32";
}

function binPath() {
  return path.join(BIN_DIR, isWindows() ? "typst.exe" : "typst");
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readTextIfExists(filePath) {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

function pickAsset(assets) {
  const arch = process.arch;
  const platform = process.platform;

  const candidates = [];

  if (platform === "win32") {
    if (arch === "x64") {
      candidates.push({ tokens: ["windows", "x86_64"], ext: ".zip" });
      candidates.push({ tokens: ["windows", "x64"], ext: ".zip" });
    } else if (arch === "arm64") {
      candidates.push({ tokens: ["windows", "aarch64"], ext: ".zip" });
      candidates.push({ tokens: ["windows", "arm64"], ext: ".zip" });
    }
  } else if (platform === "darwin") {
    if (arch === "arm64") {
      candidates.push({ tokens: ["apple-darwin", "aarch64"], ext: ".tar.xz" });
      candidates.push({ tokens: ["apple-darwin", "aarch64"], ext: ".tar.gz" });
      candidates.push({ tokens: ["darwin", "aarch64"], ext: ".tar.xz" });
      candidates.push({ tokens: ["darwin", "aarch64"], ext: ".tar.gz" });
      candidates.push({ tokens: ["apple-darwin", "arm64"], ext: ".tar.xz" });
      candidates.push({ tokens: ["apple-darwin", "arm64"], ext: ".tar.gz" });
    } else {
      candidates.push({ tokens: ["apple-darwin", "x86_64"], ext: ".tar.xz" });
      candidates.push({ tokens: ["apple-darwin", "x86_64"], ext: ".tar.gz" });
      candidates.push({ tokens: ["darwin", "x86_64"], ext: ".tar.xz" });
      candidates.push({ tokens: ["darwin", "x86_64"], ext: ".tar.gz" });
      candidates.push({ tokens: ["apple-darwin", "x64"], ext: ".tar.xz" });
      candidates.push({ tokens: ["apple-darwin", "x64"], ext: ".tar.gz" });
    }
  } else {
    // linux and others
    if (arch === "arm64") {
      candidates.push({ tokens: ["unknown-linux-gnu", "aarch64"], ext: ".tar.xz" });
      candidates.push({ tokens: ["unknown-linux-gnu", "aarch64"], ext: ".tar.gz" });
      candidates.push({ tokens: ["unknown-linux-musl", "aarch64"], ext: ".tar.xz" });
      candidates.push({ tokens: ["unknown-linux-musl", "aarch64"], ext: ".tar.gz" });
      candidates.push({ tokens: ["linux", "aarch64"], ext: ".tar.xz" });
      candidates.push({ tokens: ["linux", "aarch64"], ext: ".tar.gz" });
    } else {
      candidates.push({ tokens: ["unknown-linux-gnu", "x86_64"], ext: ".tar.xz" });
      candidates.push({ tokens: ["unknown-linux-gnu", "x86_64"], ext: ".tar.gz" });
      candidates.push({ tokens: ["unknown-linux-musl", "x86_64"], ext: ".tar.xz" });
      candidates.push({ tokens: ["unknown-linux-musl", "x86_64"], ext: ".tar.gz" });
      candidates.push({ tokens: ["linux", "x86_64"], ext: ".tar.xz" });
      candidates.push({ tokens: ["linux", "x86_64"], ext: ".tar.gz" });
    }
  }

  for (const candidate of candidates) {
    const asset = assets.find((a) => {
      const name = String(a?.name ?? "");
      if (!name.endsWith(candidate.ext)) return false;
      return candidate.tokens.every((t) => name.includes(t));
    });
    if (asset) return asset;
  }

  return null;
}

async function githubLatestRelease() {
  const url = `https://api.github.com/repos/${REPO}/releases/latest`;
  const res = await fetch(url, {
    headers: {
      "accept": "application/vnd.github+json",
      "user-agent": "typst-web-local-editor"
    }
  });
  if (!res.ok) {
    throw new Error(`GitHub API 请求失败: ${res.status} ${res.statusText}`);
  }
  return await res.json();
}

async function download(url, dest) {
  const res = await fetch(url, {
    headers: { "user-agent": "typst-web-local-editor" }
  });
  if (!res.ok) {
    throw new Error(`下载失败: ${res.status} ${res.statusText}`);
  }
  const arrayBuffer = await res.arrayBuffer();
  await fs.writeFile(dest, Buffer.from(arrayBuffer));
}

function execOrThrow(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit", ...options });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} 退出码 ${code}`));
    });
  });
}

async function findTypstBinary(rootDir) {
  const target = isWindows() ? "typst.exe" : "typst";
  const queue = [rootDir];
  while (queue.length > 0) {
    const dir = queue.shift();
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) queue.push(fullPath);
      else if (entry.isFile() && entry.name === target) return fullPath;
    }
  }
  return null;
}

async function main() {
  await fs.mkdir(BIN_DIR, { recursive: true });

  const existingBin = await fileExists(binPath());
  const existingVersion = (await readTextIfExists(VERSION_FILE))?.trim() ?? "";

  if (process.env.TYPST_NO_UPDATE === "1" && existingBin) {
    console.log(`TYPST_NO_UPDATE=1：使用已存在的 typst (${existingVersion || "unknown"})`);
    return;
  }

  const release = await githubLatestRelease();
  const tag = String(release?.tag_name ?? "").trim();
  if (!tag) {
    throw new Error("无法解析最新 Typst 版本号（tag_name 为空）");
  }

  if (existingBin && existingVersion === tag) {
    return;
  }

  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const asset = pickAsset(assets);
  if (!asset?.browser_download_url || !asset?.name) {
    throw new Error(`未找到匹配当前平台的 Typst 发行包: ${process.platform} ${process.arch}`);
  }

  console.log(`下载 Typst ${tag} (${asset.name})...`);
  const archivePath = path.join(BIN_DIR, asset.name);
  await download(asset.browser_download_url, archivePath);

  const extractDir = await fs.mkdtemp(path.join(os.tmpdir(), "typst-extract-"));
  try {
    if (String(asset.name).endsWith(".zip")) {
      const zip = new AdmZip(archivePath);
      zip.extractAllTo(extractDir, true);
    } else {
      const name = String(asset.name);
      const tarArgs = name.endsWith(".tar.gz")
        ? ["-xzf", archivePath, "-C", extractDir]
        : ["-xJf", archivePath, "-C", extractDir];
      await execOrThrow("tar", tarArgs);
    }

    const extractedBin = await findTypstBinary(extractDir);
    if (!extractedBin) {
      throw new Error("解压后未找到 typst 可执行文件");
    }

    await fs.copyFile(extractedBin, binPath());
    if (!isWindows()) {
      await fs.chmod(binPath(), 0o755);
    }
    await fs.writeFile(VERSION_FILE, `${tag}\n`, "utf8");
  } finally {
    await fs.rm(extractDir, { recursive: true, force: true });
    await fs.rm(archivePath, { force: true });
  }

  console.log(`Typst 已安装: ${binPath()}`);
}

main().catch((err) => {
  console.error(err?.stack || String(err));
  process.exit(1);
});
