#!/usr/bin/env node
/**
 * 拉取首页精选提示词封面到 web/public/home-prompts，供桌面安装包本地加载。
 * Usage:
 *   node scripts/prepare-home-prompt-covers.mjs
 *   PROMPTS_API_BASE=https://agent.omniall.ai PAGE_SIZE=12 node scripts/prepare-home-prompt-covers.mjs
 */
import { spawnSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(rootDir, "web", "public", "home-prompts");
const apiBase = String(process.env.PROMPTS_API_BASE || "https://agent.omniall.ai").replace(/\/$/, "");
const pageSize = Number(process.env.PAGE_SIZE || 12);

function safeExt(url) {
  const fromUrl = extname(new URL(url).pathname).toLowerCase();
  if ([".webp", ".jpg", ".jpeg", ".png", ".gif", ".avif"].includes(fromUrl)) return fromUrl;
  return ".webp";
}

function downloadWithCurl(url, filePath) {
  const result = spawnSync(
    "curl",
    ["-fsSL", "--connect-timeout", "10", "--max-time", "40", "-A", "omniall-canvas-home-prompts/1.0", "-o", filePath, url],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || `curl exit ${result.status}`).trim());
  }
}

async function main() {
  const listUrl = `${apiBase}/api/prompts?pageSize=${pageSize}`;
  console.log(`==> fetching ${listUrl}`);
  const listResult = spawnSync(
    "curl",
    ["-fsSL", "--connect-timeout", "10", "--max-time", "30", "-A", "omniall-canvas-home-prompts/1.0", "-H", "Accept: application/json", listUrl],
    { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
  );
  if (listResult.status !== 0) {
    throw new Error((listResult.stderr || `prompts api curl exit ${listResult.status}`).trim());
  }
  const payload = JSON.parse(listResult.stdout);
  const items = payload?.data?.items || payload?.items || [];
  if (!Array.isArray(items) || items.length === 0) throw new Error("prompts api returned empty items");

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const localItems = [];

  for (const item of items) {
    const id = String(item.id || "").trim();
    const coverUrl = String(item.coverUrl || "").trim();
    if (!id || !coverUrl) continue;
    const ext = safeExt(coverUrl);
    const fileName = `${id}${ext}`;
    const saved = join(outDir, fileName);
    try {
      downloadWithCurl(coverUrl, saved);
      localItems.push({
        id,
        title: item.title || id,
        coverUrl: `/home-prompts/${fileName}`,
        prompt: item.prompt || "",
        tags: Array.isArray(item.tags) ? item.tags : [],
        category: item.category || "",
        githubUrl: "",
        preview: item.preview || "",
        createdAt: item.createdAt || "",
        updatedAt: item.updatedAt || "",
      });
      console.log(`  saved ${fileName}`);
    } catch (error) {
      console.warn(`  skip ${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (localItems.length === 0) throw new Error("no covers downloaded");

  const manifest = {
    generatedAt: new Date().toISOString(),
    source: listUrl,
    items: localItems,
  };
  await writeFile(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log(`==> wrote ${localItems.length} items -> ${join(outDir, "manifest.json")}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
