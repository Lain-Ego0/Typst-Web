import compression from "compression";
import express from "express";
import path from "node:path";
import sirv from "sirv";
import { compileTypst, compileTypstProject, listTypstFonts } from "./typst.mjs";

const isDev = process.argv.includes("--dev") || process.env.NODE_ENV !== "production";
const port = Number(process.env.PORT || 5173);

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "50mb" }));

app.post("/api/compile", async (req, res) => {
  try {
    const body = req.body ?? {};
    const format = typeof body.format === "string" ? body.format : "pdf";

    const isProject = typeof body.projectId === "string" && body.projectId.trim().length > 0;

    const result = isProject
      ? await compileTypstProject({
          projectId: body.projectId,
          entryPath: typeof body.entryPath === "string" ? body.entryPath : "main.typ",
          files: Array.isArray(body.files) ? body.files : [],
          preamble: typeof body.preamble === "string" ? body.preamble : "",
          format
        })
      : await compileTypst({
          source: (() => {
            if (typeof body.source !== "string") {
              throw new Error("请求体需要包含 source: string（或使用 projectId 模式）");
            }
            return body.source;
          })(),
          format
        });

    const { bytes, mime } = result;
    res.setHeader("Content-Type", mime);
    res.send(bytes);
  } catch (err) {
    res.status(400).json({ error: err?.message ?? String(err) });
  }
});

app.get("/api/fonts", async (_req, res) => {
  try {
    const fonts = await listTypstFonts();
    res.json({ fonts });
  } catch (err) {
    res.status(500).json({ error: err?.message ?? String(err) });
  }
});

if (isDev) {
  const { createServer: createViteServer } = await import("vite");
  const vite = await createViteServer({
    server: { middlewareMode: true },
    appType: "custom"
  });
  app.use(vite.middlewares);
} else {
  app.use(compression());
  app.use("/", sirv(path.join(process.cwd(), "dist", "client"), { single: true }));
}

app.listen(port, () => {
  console.log(`[typst-web] ${isDev ? "dev" : "prod"} http://localhost:${port}`);
});
