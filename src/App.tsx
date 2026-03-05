import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, compileProjectPdf, listFonts, type ProjectFileUpdate } from "./api";
import { DEFAULT_TYPST } from "./defaultTypst";
import { TypstEditor } from "./editor/TypstEditor";

declare global {
  interface Window {
    showOpenFilePicker?: (options?: any) => Promise<any[]>;
    showSaveFilePicker?: (options?: any) => Promise<any>;
    showDirectoryPicker?: (options?: any) => Promise<any>;
  }
}

type FileKind = "text" | "binary";

type ProjectFile = {
  path: string;
  kind: FileKind;
  content: string; // utf8 text or base64 for binary
};

type ProjectState = {
  entryPath: string;
  activePath: string;
  files: Record<string, ProjectFile>;
};

type Theme = "light" | "dark";
type PagePreset = "A4" | "A3" | "A5" | "Letter" | "Legal" | "Custom";
type Orientation = "portrait" | "landscape";

type SettingsState = {
  theme: Theme;
  autoCompile: boolean;
  page: {
    preset: PagePreset;
    orientation: Orientation;
    customWidthMm: number;
    customHeightMm: number;
    marginMm: number;
  };
  fonts: {
    latin: string;
    cjk: string;
    sizePt: number;
  };
};

const LS_SOURCE = "typst-web.source";
const LS_SETTINGS = "typst-web.settings";

function downloadText(filename: string, text: string) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function makeProjectId() {
  const raw =
    typeof crypto?.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16)}`;
  const cleaned = raw.replaceAll(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
  return cleaned.length >= 8 ? cleaned : cleaned.padEnd(8, "0");
}

function normalizeClientPath(p: string) {
  return String(p).replaceAll("\\", "/").replace(/^\/+/, "");
}

function stripTopLevelDir(paths: string[]) {
  const segs = paths
    .map((p) => p.replaceAll("\\", "/"))
    .filter(Boolean)
    .map((p) => p.split("/").filter(Boolean));
  if (segs.length === 0) return paths;
  const first = segs[0][0];
  if (!first) return paths;
  if (!segs.every((s) => s[0] === first)) return paths;
  return paths.map((p) => {
    const normalized = p.replaceAll("\\", "/");
    const idx = normalized.indexOf("/");
    return idx >= 0 ? normalized.slice(idx + 1) : normalized;
  });
}

function base64FromArrayBuffer(buf: ArrayBuffer) {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function readBrowserFile(file: File): Promise<{ kind: FileKind; content: string }> {
  const name = file.name.toLowerCase();
  const isText =
    name.endsWith(".typ") ||
    name.endsWith(".typst") ||
    name.endsWith(".txt") ||
    name.endsWith(".md") ||
    name.endsWith(".json") ||
    name.endsWith(".yaml") ||
    name.endsWith(".yml") ||
    name.endsWith(".toml") ||
    name.endsWith(".csv") ||
    name.endsWith(".tsv") ||
    name.endsWith(".svg") ||
    name.endsWith(".xml") ||
    name.endsWith(".css") ||
    name.endsWith(".js") ||
    name.endsWith(".ts") ||
    name.endsWith(".tsx") ||
    name.endsWith(".jsx");

  if (isText) return { kind: "text", content: await file.text() };
  const buf = await file.arrayBuffer();
  return { kind: "binary", content: base64FromArrayBuffer(buf) };
}

async function walkDirectoryHandle(handle: any, prefix: string, out: ProjectFile[], handlesMap: Map<string, any>) {
  for await (const entry of handle.values()) {
    if (entry.kind === "file") {
      const file = await entry.getFile();
      const { kind, content } = await readBrowserFile(file);
      const rel = normalizeClientPath(prefix + entry.name);
      out.push({ path: rel, kind, content });
      handlesMap.set(rel, entry);
    } else if (entry.kind === "directory") {
      await walkDirectoryHandle(entry, `${prefix}${entry.name}/`, out, handlesMap);
    }
  }
}

function escapeTypstString(value: string) {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

function buildPreamble(s: SettingsState) {
  const paperTable: Record<PagePreset, { w: number; h: number; unit: "mm" | "in" }> = {
    A3: { w: 297, h: 420, unit: "mm" },
    A4: { w: 210, h: 297, unit: "mm" },
    A5: { w: 148, h: 210, unit: "mm" },
    Letter: { w: 8.5, h: 11, unit: "in" },
    Legal: { w: 8.5, h: 14, unit: "in" },
    Custom: { w: s.page.customWidthMm, h: s.page.customHeightMm, unit: "mm" }
  };

  const paper = paperTable[s.page.preset] ?? paperTable.A4;
  const w = s.page.orientation === "landscape" ? paper.h : paper.w;
  const h = s.page.orientation === "landscape" ? paper.w : paper.h;
  const unit = paper.unit;
  const margin = Number.isFinite(s.page.marginMm) ? Math.max(0, s.page.marginMm) : 20;

  const sizePt = Number.isFinite(s.fonts.sizePt) ? Math.max(6, Math.min(64, s.fonts.sizePt)) : 14;
  const latin = s.fonts.latin.trim();
  const cjk = s.fonts.cjk.trim();

  const lines: string[] = [];
  lines.push(`#set page(width: ${w}${unit}, height: ${h}${unit}, margin: ${margin}mm)`);

  if (latin && cjk) {
    lines.push(`#set text(font: ("${escapeTypstString(latin)}", "${escapeTypstString(cjk)}"), size: ${sizePt}pt)`);
  } else if (latin) {
    lines.push(`#set text(font: "${escapeTypstString(latin)}", size: ${sizePt}pt)`);
  } else if (cjk) {
    lines.push(`#set text(font: "${escapeTypstString(cjk)}", size: ${sizePt}pt)`);
  } else {
    lines.push(`#set text(size: ${sizePt}pt)`);
  }

  return lines.join("\n");
}

function loadSettings(): SettingsState {
  const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? false;
  const raw = localStorage.getItem(LS_SETTINGS);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<SettingsState>;
      return {
        theme: parsed.theme === "light" || parsed.theme === "dark" ? parsed.theme : prefersDark ? "dark" : "light",
        autoCompile: typeof parsed.autoCompile === "boolean" ? parsed.autoCompile : true,
        page: {
          preset: (parsed.page?.preset as PagePreset) || "A4",
          orientation: (parsed.page?.orientation as Orientation) || "portrait",
          customWidthMm: Number(parsed.page?.customWidthMm || 210),
          customHeightMm: Number(parsed.page?.customHeightMm || 297),
          marginMm: Number(parsed.page?.marginMm || 20)
        },
        fonts: {
          latin: String(parsed.fonts?.latin || ""),
          cjk: String(parsed.fonts?.cjk || ""),
          sizePt: Number(parsed.fonts?.sizePt || 14)
        }
      };
    } catch {
      // ignore
    }
  }

  const legacyAuto = localStorage.getItem("typst-web.auto");
  const legacyAutoCompile = legacyAuto === null ? true : legacyAuto !== "0";

  return {
    theme: prefersDark ? "dark" : "light",
    autoCompile: legacyAutoCompile,
    page: {
      preset: "A4",
      orientation: "portrait",
      customWidthMm: 210,
      customHeightMm: 297,
      marginMm: 20
    },
    fonts: {
      latin: "",
      cjk: "",
      sizePt: 14
    }
  };
}

export function App() {
  const [systemFonts, setSystemFonts] = useState<string[]>([]);
  const [settings, setSettings] = useState<SettingsState>(() => loadSettings());

  const [projectId, setProjectId] = useState<string>(() => makeProjectId());
  const [project, setProject] = useState<ProjectState>(() => {
    const initial = localStorage.getItem(LS_SOURCE) || DEFAULT_TYPST;
    return {
      entryPath: "main.typ",
      activePath: "main.typ",
      files: {
        "main.typ": { path: "main.typ", kind: "text", content: initial }
      }
    };
  });

  const [pdfUrl, setPdfUrl] = useState<string>("");
  const [error, setError] = useState<string>("");
  const [isCompiling, setIsCompiling] = useState<boolean>(false);
  const [lastOkAt, setLastOkAt] = useState<number | null>(null);
  const [rev, setRev] = useState<number>(0);

  const projectRef = useRef<ProjectState>(project);
  projectRef.current = project;
  const settingsRef = useRef<SettingsState>(settings);
  settingsRef.current = settings;
  const projectIdRef = useRef<string>(projectId);
  projectIdRef.current = projectId;

  const fileHandlesRef = useRef<Map<string, any>>(new Map());
  const dirtyPathsRef = useRef<Set<string>>(new Set(["main.typ"]));

  useEffect(() => {
    localStorage.setItem(LS_SETTINGS, JSON.stringify(settings));
  }, [settings]);

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
  }, [settings.theme]);

  useEffect(() => {
    const text = project.files["main.typ"]?.content;
    if (typeof text === "string") localStorage.setItem(LS_SOURCE, text);
  }, [project.files]);

  useEffect(() => {
    void listFonts()
      .then((fonts) => setSystemFonts(fonts))
      .catch(() => setSystemFonts([]));
  }, []);

  const commonLatinFonts = useMemo(
    () => [
      "Times New Roman",
      "Arial",
      "Helvetica",
      "Georgia",
      "Calibri",
      "Cambria",
      "Noto Sans",
      "Noto Serif",
      "Libertinus Serif",
      "Libertinus Sans",
      "DejaVu Sans",
      "DejaVu Serif",
      "Liberation Sans",
      "Liberation Serif",
      "Linux Libertine"
    ],
    []
  );

  const commonCjkFonts = useMemo(
    () => [
      "Microsoft YaHei",
      "SimSun",
      "SimHei",
      "PingFang SC",
      "Songti SC",
      "Heiti SC",
      "Noto Sans CJK SC",
      "Noto Serif CJK SC",
      "Source Han Sans SC",
      "Source Han Serif SC",
      "WenQuanYi Micro Hei",
      "Droid Sans Fallback"
    ],
    []
  );

  const compile = useMemo(() => {
    let seq = 0;
    return async () => {
      const id = ++seq;
      setIsCompiling(true);
      setError("");

      try {
        const currentProject = projectRef.current;
        const preamble = buildPreamble(settingsRef.current);

        const dirty = Array.from(dirtyPathsRef.current);
        const updates: ProjectFileUpdate[] = dirty
          .map((p) => currentProject.files[p])
          .filter(Boolean)
          .map((f) => ({
            path: f.path,
            encoding: f.kind === "binary" ? "base64" : "utf8",
            content: f.content
          }));

        let blob: Blob;
        try {
          blob = await compileProjectPdf({
            projectId: projectIdRef.current,
            entryPath: currentProject.entryPath,
            files: updates,
            preamble
          });
          for (const p of dirty) dirtyPathsRef.current.delete(p);
        } catch (err: any) {
          if (err instanceof ApiError && err.kind === "http") {
            for (const p of dirty) dirtyPathsRef.current.delete(p);
          }
          throw err;
        }

        if (id !== seq) return;
        const nextUrl = URL.createObjectURL(blob);
        setPdfUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return nextUrl;
        });
        setLastOkAt(Date.now());
      } catch (e: any) {
        if (id !== seq) return;
        setError(e?.message ? String(e.message) : String(e));
      } finally {
        if (id === seq) setIsCompiling(false);
      }
    };
  }, []);

  useEffect(() => {
    if (!settings.autoCompile) return;
    const t = window.setTimeout(() => void compile(), 500);
    return () => window.clearTimeout(t);
  }, [settings.autoCompile, compile, rev]);

  useEffect(() => {
    void compile();
  }, [compile]);

  function loadProjectFromFiles(files: ProjectFile[], handlesMap: Map<string, any>) {
    const filtered = files
      .map((f) => ({ ...f, path: normalizeClientPath(f.path) }))
      .filter((f) => f.path && !f.path.endsWith("/"))
      .filter((f) => !f.path.startsWith(".git/") && !f.path.includes("/.git/"));

    const fileMap: Record<string, ProjectFile> = {};
    for (const f of filtered) fileMap[f.path] = f;

    let entry = "main.typ";
    if (!fileMap[entry] || fileMap[entry].kind !== "text") {
      const candidates = Object.keys(fileMap)
        .filter((p) => p.toLowerCase().endsWith(".typ") && fileMap[p]?.kind === "text")
        .sort((a, b) => a.localeCompare(b));
      entry = candidates[0] || "main.typ";
      if (!fileMap[entry]) {
        fileMap[entry] = { path: entry, kind: "text", content: DEFAULT_TYPST };
      }
    }

    const nextId = makeProjectId();
    projectIdRef.current = nextId;
    setProjectId(nextId);

    fileHandlesRef.current = handlesMap;
    setProject({ entryPath: entry, activePath: entry, files: fileMap });

    dirtyPathsRef.current = new Set(Object.keys(fileMap));
    setError("");
    setLastOkAt(null);
    setPdfUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return "";
    });
    setRev((r) => r + 1);
  }

  async function importFiles() {
    try {
      if (window.showOpenFilePicker) {
        const handles = await window.showOpenFilePicker({ multiple: true });
        const files: ProjectFile[] = [];
        const handlesMap = new Map<string, any>();
        for (const handle of handles) {
          const file = await handle.getFile();
          const { kind, content } = await readBrowserFile(file);
          const relPath = normalizeClientPath(file.name);
          files.push({ path: relPath, kind, content });
          handlesMap.set(relPath, handle);
        }
        loadProjectFromFiles(files, handlesMap);
        return;
      }
    } catch {
      // fallthrough to input
    }

    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.onchange = async () => {
      const list = Array.from(input.files || []);
      if (list.length === 0) return;
      const files: ProjectFile[] = [];
      for (const file of list) {
        const { kind, content } = await readBrowserFile(file);
        files.push({ path: normalizeClientPath(file.name), kind, content });
      }
      loadProjectFromFiles(files, new Map());
    };
    input.click();
  }

  async function importFolder() {
    try {
      if (window.showDirectoryPicker) {
        const dirHandle = await window.showDirectoryPicker();
        const files: ProjectFile[] = [];
        const handlesMap = new Map<string, any>();
        await walkDirectoryHandle(dirHandle, "", files, handlesMap);
        loadProjectFromFiles(files, handlesMap);
        return;
      }
    } catch {
      // fallthrough to input
    }

    const input = document.createElement("input");
    input.type = "file";
    (input as any).webkitdirectory = true;
    (input as any).directory = true;
    input.multiple = true;
    input.onchange = async () => {
      const list = Array.from(input.files || []);
      if (list.length === 0) return;
      const paths = list.map((f) => String((f as any).webkitRelativePath || f.name));
      const stripped = stripTopLevelDir(paths);

      const files: ProjectFile[] = [];
      for (let i = 0; i < list.length; i++) {
        const file = list[i];
        const { kind, content } = await readBrowserFile(file);
        const rel = normalizeClientPath(stripped[i] || file.name);
        files.push({ path: rel, kind, content });
      }
      loadProjectFromFiles(files, new Map());
    };
    input.click();
  }

  async function saveActiveFile() {
    const currentProject = projectRef.current;
    const activePath = currentProject.activePath;
    const file = currentProject.files[activePath];
    if (!file || file.kind !== "text") return;

    const suggestedName = activePath.split("/").pop() || "main.typ";
    const handle = fileHandlesRef.current.get(activePath);
    try {
      if (handle?.createWritable) {
        const writable = await handle.createWritable();
        await writable.write(file.content);
        await writable.close();
        return;
      }
      if (window.showSaveFilePicker) {
        const nextHandle = await window.showSaveFilePicker({
          suggestedName,
          types: [{ description: "文本", accept: { "text/plain": [".typ", ".txt"] } }]
        });
        const writable = await nextHandle.createWritable();
        await writable.write(file.content);
        await writable.close();
        fileHandlesRef.current.set(activePath, nextHandle);
        return;
      }
    } catch {
      // fallthrough to download
    }

    downloadText(suggestedName, file.content);
  }

  function downloadPdf() {
    if (!pdfUrl) return;
    const a = document.createElement("a");
    a.href = pdfUrl;
    a.download = "output.pdf";
    a.click();
  }

  function setActivePath(p: string) {
    setProject((prev) => (prev.files[p] ? { ...prev, activePath: p } : prev));
  }

  function setEntryPath(p: string) {
    setProject((prev) => (prev.files[p] ? { ...prev, entryPath: p } : prev));
    setRev((r) => r + 1);
  }

  function updateActiveContent(next: string) {
    const activePath = projectRef.current.activePath;
    dirtyPathsRef.current.add(activePath);
    setProject((prev) => {
      const file = prev.files[activePath];
      if (!file || file.kind !== "text") return prev;
      return { ...prev, files: { ...prev.files, [activePath]: { ...file, content: next } } };
    });
    setRev((r) => r + 1);
  }

  const activeFile = project.files[project.activePath];
  const isDark = settings.theme === "dark";

  return (
    <div className="app">
      <header className="toolbar">
        <div className="title">Typst Web（本地编辑器）</div>
        <div className="spacer" />
        <label className="toggle">
          <input
            type="checkbox"
            checked={settings.autoCompile}
            onChange={(e) => {
              setSettings((s) => ({ ...s, autoCompile: e.target.checked }));
              setRev((r) => r + 1);
            }}
          />
          自动编译
        </label>
        <button
          onClick={() => setSettings((s) => ({ ...s, theme: s.theme === "dark" ? "light" : "dark" }))}
          title={isDark ? "切换到亮色" : "切换到暗色"}
        >
          主题：{isDark ? "暗" : "亮"}
        </button>
        <button onClick={() => void compile()} disabled={isCompiling}>
          {isCompiling ? "编译中…" : "编译"}
        </button>
        <button onClick={downloadPdf} disabled={!pdfUrl}>
          导出 PDF
        </button>
      </header>

      <main className="main">
        <aside className="pane sidebar">
          <div className="section">
            <div className="sectionTitle">项目</div>
            <div className="row">
              <button onClick={() => void importFiles()}>导入文件</button>
              <button onClick={() => void importFolder()}>导入文件夹</button>
            </div>
            <div className="row">
              <button onClick={() => void saveActiveFile()} disabled={!activeFile || activeFile.kind !== "text"}>
                保存当前文件
              </button>
              <button onClick={() => void compile()} disabled={isCompiling}>
                重新编译
              </button>
            </div>
          </div>

          <div className="section">
            <div className="sectionTitle">文件</div>
            <div className="fileList" role="list">
              {Object.keys(project.files)
                .sort((a, b) => a.localeCompare(b))
                .map((p) => {
                  const f = project.files[p];
                  const isActive = p === project.activePath;
                  const isEntry = p === project.entryPath;
                  return (
                    <div key={p} className={`fileItem ${isActive ? "active" : ""}`} role="listitem">
                      <button className="fileBtn" onClick={() => setActivePath(p)} title={p}>
                        <span className="filePath">{p}</span>
                        {f.kind === "binary" ? <span className="badge">二进制</span> : null}
                        {isEntry ? <span className="badge entry">入口</span> : null}
                      </button>
                      {!isEntry && f.kind === "text" ? (
                        <button className="miniBtn" onClick={() => setEntryPath(p)} title="设为入口">
                          设为入口
                        </button>
                      ) : null}
                    </div>
                  );
                })}
            </div>
          </div>

          <div className="section">
            <div className="sectionTitle">版面</div>
            <div className="form">
              <label>
                纸张
                <select
                  value={settings.page.preset}
                  onChange={(e) => {
                    const preset = e.target.value as PagePreset;
                    setSettings((s) => ({ ...s, page: { ...s.page, preset } }));
                    setRev((r) => r + 1);
                  }}
                >
                  <option value="A4">A4</option>
                  <option value="A3">A3</option>
                  <option value="A5">A5</option>
                  <option value="Letter">Letter</option>
                  <option value="Legal">Legal</option>
                  <option value="Custom">自定义</option>
                </select>
              </label>

              <label>
                方向
                <select
                  value={settings.page.orientation}
                  onChange={(e) => {
                    const orientation = e.target.value as Orientation;
                    setSettings((s) => ({ ...s, page: { ...s.page, orientation } }));
                    setRev((r) => r + 1);
                  }}
                >
                  <option value="portrait">纵向</option>
                  <option value="landscape">横向</option>
                </select>
              </label>

              {settings.page.preset === "Custom" ? (
                <div className="row">
                  <label>
                    宽(mm)
                    <input
                      type="number"
                      value={settings.page.customWidthMm}
                      min={10}
                      onChange={(e) => {
                        const v = Number(e.target.value || 0);
                        setSettings((s) => ({ ...s, page: { ...s.page, customWidthMm: v } }));
                        setRev((r) => r + 1);
                      }}
                    />
                  </label>
                  <label>
                    高(mm)
                    <input
                      type="number"
                      value={settings.page.customHeightMm}
                      min={10}
                      onChange={(e) => {
                        const v = Number(e.target.value || 0);
                        setSettings((s) => ({ ...s, page: { ...s.page, customHeightMm: v } }));
                        setRev((r) => r + 1);
                      }}
                    />
                  </label>
                </div>
              ) : null}

              <label>
                边距(mm)
                <input
                  type="number"
                  value={settings.page.marginMm}
                  min={0}
                  onChange={(e) => {
                    const v = Number(e.target.value || 0);
                    setSettings((s) => ({ ...s, page: { ...s.page, marginMm: v } }));
                    setRev((r) => r + 1);
                  }}
                />
              </label>
            </div>
          </div>

          <div className="section">
            <div className="sectionTitle">字体</div>
            <div className="form">
              <label>
                英文/西文字体
                <input
                  list="latin-fonts"
                  value={settings.fonts.latin}
                  placeholder="例如 Times New Roman / Libertinus Serif"
                  onChange={(e) => {
                    setSettings((s) => ({ ...s, fonts: { ...s.fonts, latin: e.target.value } }));
                    setRev((r) => r + 1);
                  }}
                />
              </label>
              <label>
                中文字体
                <input
                  list="cjk-fonts"
                  value={settings.fonts.cjk}
                  placeholder="例如 Microsoft YaHei / Noto Sans CJK SC"
                  onChange={(e) => {
                    setSettings((s) => ({ ...s, fonts: { ...s.fonts, cjk: e.target.value } }));
                    setRev((r) => r + 1);
                  }}
                />
              </label>
              <label>
                字号(pt)
                <input
                  type="number"
                  min={6}
                  max={64}
                  value={settings.fonts.sizePt}
                  onChange={(e) => {
                    const v = Number(e.target.value || 14);
                    setSettings((s) => ({ ...s, fonts: { ...s.fonts, sizePt: v } }));
                    setRev((r) => r + 1);
                  }}
                />
              </label>
            </div>
          </div>

          <datalist id="latin-fonts">
            {[...new Set([...commonLatinFonts, ...systemFonts])].map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
          <datalist id="cjk-fonts">
            {[...new Set([...commonCjkFonts, ...systemFonts])].map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
        </aside>

        <section className="pane editorPane">
          {activeFile?.kind === "text" ? (
            <TypstEditor theme={settings.theme} value={activeFile.content} onChange={updateActiveContent} />
          ) : (
            <div className="placeholder">该文件为二进制，无法编辑。</div>
          )}
        </section>

        <section className="pane previewPane">
          {error ? (
            <pre className="error">{error}</pre>
          ) : pdfUrl ? (
            <iframe className="preview" src={pdfUrl} title="preview" />
          ) : (
            <div className="placeholder">暂无预览</div>
          )}
          <div className="status">
            {lastOkAt ? `最近成功编译：${new Date(lastOkAt).toLocaleTimeString()}` : "尚未成功编译"}
          </div>
        </section>
      </main>
    </div>
  );
}
