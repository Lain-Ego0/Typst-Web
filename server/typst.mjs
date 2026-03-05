import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const DEFAULT_TIMEOUT_MS = Number(process.env.TYPST_TIMEOUT_MS || 15000);
const PROJECT_TTL_MS = Number(process.env.TYPST_WEB_PROJECT_TTL_MS || 1000 * 60 * 60 * 6);
const PROJECTS_BASE_DIR = path.join(os.tmpdir(), "typst-web-projects");

/** @type {Map<string, { dir: string; lastUsedAt: number }>} */
const projects = new Map();

/** @type {{ at: number; fonts: string[] } | null} */
let fontCache = null;

function isWindows() {
  return process.platform === "win32";
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function resolveTypstBin() {
  if (process.env.TYPST_BIN) return process.env.TYPST_BIN;

  const localBin = path.join(process.cwd(), ".typst-bin", isWindows() ? "typst.exe" : "typst");
  if (await fileExists(localBin)) return localBin;

  return "typst";
}

function runWithTimeout(command, args, { cwd, timeoutMs }) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd });

    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => (stdout += chunk));
    child.stderr?.on("data", (chunk) => (stderr += chunk));

    const killTimer = setTimeout(() => {
      child.kill("SIGKILL");
    }, timeoutMs);

    child.on("error", (err) => {
      clearTimeout(killTimer);
      resolve({
        code: -1,
        stdout,
        stderr: `${stderr}\n${err?.message ?? String(err)}`.trim()
      });
    });

    child.on("close", (code) => {
      clearTimeout(killTimer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

export async function compileTypst({ source, format }) {
  const safeFormat = format === "svg" ? "svg" : "pdf";
  const mime = safeFormat === "svg" ? "image/svg+xml" : "application/pdf";

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "typst-web-"));
  try {
    const inputPath = path.join(tmpDir, "main.typ");
    const outputPath = path.join(tmpDir, `out.${safeFormat}`);
    await fs.writeFile(inputPath, source, "utf8");

    const typst = await resolveTypstBin();
    const args = ["compile", inputPath, outputPath];
    const { code, stderr } = await runWithTimeout(typst, args, {
      cwd: tmpDir,
      timeoutMs: DEFAULT_TIMEOUT_MS
    });
    if (code !== 0) {
      const message = (stderr || "").trim() || `typst 编译失败 (exit ${code})`;
      throw new Error(message);
    }

    const bytes = await fs.readFile(outputPath);
    return { bytes, mime };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

function assertValidProjectId(projectId) {
  const id = String(projectId || "").trim();
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(id)) {
    throw new Error("projectId 非法（仅允许字母数字 _-，长度 8-64）");
  }
  return id;
}

function normalizeRelPath(relPath) {
  const raw = String(relPath || "").replaceAll("\\", "/");
  if (!raw || raw.includes("\0")) throw new Error("文件路径非法");
  const normalized = path.posix.normalize(raw).replace(/^\/+/, "");
  if (!normalized || normalized === "." || normalized.startsWith("../") || normalized.includes("/../")) {
    throw new Error(`文件路径越界: ${raw}`);
  }
  return normalized;
}

function escapeTypstString(value) {
  return String(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

async function ensureProjectsBaseDir() {
  await fs.mkdir(PROJECTS_BASE_DIR, { recursive: true });
}

async function cleanupExpiredProjects() {
  const now = Date.now();
  const expired = [];
  for (const [id, info] of projects.entries()) {
    if (now - info.lastUsedAt > PROJECT_TTL_MS) expired.push([id, info.dir]);
  }
  for (const [id, dir] of expired) {
    projects.delete(id);
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function ensureProjectDir(projectId) {
  const id = assertValidProjectId(projectId);
  await ensureProjectsBaseDir();
  await cleanupExpiredProjects();

  const dir = path.join(PROJECTS_BASE_DIR, id);
  projects.set(id, { dir, lastUsedAt: Date.now() });
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

async function writeProjectFiles(projectDir, files) {
  for (const file of files) {
    const relPath = normalizeRelPath(file?.path);
    const encoding = file?.encoding === "base64" ? "base64" : "utf8";
    const content = file?.content;
    if (typeof content !== "string") throw new Error(`文件内容缺失: ${relPath}`);

    const absPath = path.resolve(projectDir, ...relPath.split("/"));
    const base = path.resolve(projectDir);
    if (!absPath.startsWith(base + path.sep) && absPath !== base) {
      throw new Error(`文件路径越界: ${relPath}`);
    }

    await fs.mkdir(path.dirname(absPath), { recursive: true });
    if (encoding === "base64") {
      await fs.writeFile(absPath, Buffer.from(content, "base64"));
    } else {
      await fs.writeFile(absPath, content, "utf8");
    }
  }
}

async function fileExistsInProject(projectDir, relPath) {
  const absPath = path.resolve(projectDir, ...relPath.split("/"));
  try {
    await fs.access(absPath);
    return true;
  } catch {
    return false;
  }
}

export async function compileTypstProject({ projectId, entryPath, files, preamble, format }) {
  const safeFormat = format === "svg" ? "svg" : "pdf";
  const mime = safeFormat === "svg" ? "image/svg+xml" : "application/pdf";

  const projectDir = await ensureProjectDir(projectId);
  const updates = Array.isArray(files) ? files : [];
  if (updates.length > 0) {
    await writeProjectFiles(projectDir, updates);
  }

  const entryRel = normalizeRelPath(entryPath || "main.typ");
  if (!(await fileExistsInProject(projectDir, entryRel))) {
    throw new Error(`入口文件不存在: ${entryRel}`);
  }

  const wrapperPath = path.join(projectDir, ".typst-web-entry.typ");
  const includePath = escapeTypstString(entryRel);
  const pre = typeof preamble === "string" ? preamble.trim() : "";
  const wrapperSource = `${pre ? pre + "\n\n" : ""}#include "${includePath}"\n`;
  await fs.writeFile(wrapperPath, wrapperSource, "utf8");

  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), "typst-web-out-"));
  try {
    const outputPath = path.join(outDir, `out.${safeFormat}`);
    const typst = await resolveTypstBin();
    const args = [
      "compile",
      "--format",
      safeFormat,
      "--root",
      projectDir,
      "--font-path",
      projectDir,
      wrapperPath,
      outputPath
    ];
    const { code, stderr } = await runWithTimeout(typst, args, {
      cwd: projectDir,
      timeoutMs: DEFAULT_TIMEOUT_MS
    });
    if (code !== 0) {
      const message = (stderr || "").trim() || `typst 编译失败 (exit ${code})`;
      throw new Error(message);
    }

    const bytes = await fs.readFile(outputPath);
    return { bytes, mime };
  } finally {
    await fs.rm(outDir, { recursive: true, force: true });
  }
}

export async function listTypstFonts() {
  const now = Date.now();
  if (fontCache && now - fontCache.at < 30_000) return fontCache.fonts;

  const typst = await resolveTypstBin();
  const { code, stdout, stderr } = await runWithTimeout(typst, ["fonts"], {
    cwd: process.cwd(),
    timeoutMs: DEFAULT_TIMEOUT_MS
  });
  if (code !== 0) {
    const message = (stderr || "").trim() || `typst fonts 失败 (exit ${code})`;
    throw new Error(message);
  }
  const fonts = stdout
    .split(/\r?\n/g)
    .map((s) => s.trim())
    .filter(Boolean);

  fontCache = { at: now, fonts };
  return fonts;
}
