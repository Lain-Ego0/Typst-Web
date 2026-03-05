export class ApiError extends Error {
  kind: "http" | "network";
  status?: number;

  constructor(message: string, init: { kind: "http" | "network"; status?: number }) {
    super(message);
    this.name = "ApiError";
    this.kind = init.kind;
    this.status = init.status;
  }
}

export async function compileTypstPdf(source: string): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch("/api/compile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source, format: "pdf" })
    });
  } catch (err: any) {
    throw new ApiError(err?.message ? String(err.message) : "网络错误", { kind: "network" });
  }

  if (!res.ok) {
    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      const data = await res.json().catch(() => null);
      const msg = data?.error ? String(data.error) : `编译失败: ${res.status} ${res.statusText}`;
      throw new ApiError(msg, { kind: "http", status: res.status });
    }
    throw new ApiError(`编译失败: ${res.status} ${res.statusText}`, { kind: "http", status: res.status });
  }

  return await res.blob();
}

export type ProjectFileUpdate = {
  path: string;
  encoding?: "utf8" | "base64";
  content: string;
};

export async function compileProjectPdf(params: {
  projectId: string;
  entryPath: string;
  files?: ProjectFileUpdate[];
  preamble?: string;
}): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch("/api/compile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        projectId: params.projectId,
        entryPath: params.entryPath,
        files: params.files ?? [],
        preamble: params.preamble ?? "",
        format: "pdf"
      })
    });
  } catch (err: any) {
    throw new ApiError(err?.message ? String(err.message) : "网络错误", { kind: "network" });
  }

  if (!res.ok) {
    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      const data = await res.json().catch(() => null);
      const msg = data?.error ? String(data.error) : `编译失败: ${res.status} ${res.statusText}`;
      throw new ApiError(msg, { kind: "http", status: res.status });
    }
    throw new ApiError(`编译失败: ${res.status} ${res.statusText}`, { kind: "http", status: res.status });
  }

  return await res.blob();
}

export async function listFonts(): Promise<string[]> {
  let res: Response;
  try {
    res = await fetch("/api/fonts");
  } catch (err: any) {
    throw new ApiError(err?.message ? String(err.message) : "网络错误", { kind: "network" });
  }
  if (!res.ok) throw new ApiError(`获取字体列表失败: ${res.status} ${res.statusText}`, { kind: "http", status: res.status });
  const data = await res.json().catch(() => null);
  const fonts = Array.isArray(data?.fonts) ? data.fonts.map(String) : [];
  return fonts;
}
