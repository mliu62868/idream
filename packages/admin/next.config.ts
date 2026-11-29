import type { NextConfig } from "next";
import path from "node:path";

const projectRoot = path.resolve(process.cwd());
const workspaceRoot = path.resolve(projectRoot, "..", "..");
const mainWebURL = (process.env.MAIN_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const isolatedDistDir = process.env.IDREAM_NEXT_DIST_DIR?.trim();
const isolatedTsconfigPath = process.env.IDREAM_NEXT_TSCONFIG?.trim();
const playwrightRunId = process.env.PW_RUN_ID?.trim();
const sourceDevelopment =
  process.env.IDREAM_NEXT_DEVELOPMENT === "1" &&
  process.env.NODE_ENV !== "production" &&
  isolatedDistDir === ".next-development" &&
  !isolatedTsconfigPath &&
  !playwrightRunId;
const isolatedDistMatch = isolatedDistDir?.match(
  /^\.next-playwright\/playwright-admin-(\d+)-([a-f0-9]{8})$/,
);
const isolatedTsconfigMatch = isolatedTsconfigPath?.match(
  /^\.next-playwright\/playwright-config-admin-(\d+)-([a-f0-9]{8})\/tsconfig\.json$/,
);

if (isolatedDistDir && !isolatedDistMatch && !sourceDevelopment) {
  throw new Error(
    "IDREAM_NEXT_DIST_DIR must be a Playwright-owned Admin directory",
  );
}
if (
  process.env.IDREAM_NEXT_DEVELOPMENT === "1" &&
  !sourceDevelopment
) {
  throw new Error(
    "Admin source development must use its dedicated .next-development directory",
  );
}
if (isolatedTsconfigPath && !isolatedTsconfigMatch) {
  throw new Error(
    "IDREAM_NEXT_TSCONFIG must be a Playwright-owned Admin config",
  );
}
if (
  !sourceDevelopment &&
  (Boolean(isolatedDistDir) !== Boolean(isolatedTsconfigPath) ||
    (isolatedDistMatch &&
      isolatedTsconfigMatch &&
      (isolatedDistMatch[1] !== isolatedTsconfigMatch[1] ||
        isolatedDistMatch[2] !== isolatedTsconfigMatch[2] ||
        isolatedDistMatch[2] !== playwrightRunId)))
) {
  throw new Error(
    "Playwright Admin distDir, tsconfig, port, and PW_RUN_ID must identify the same run",
  );
}

const nextConfig: NextConfig = {
  ...(isolatedDistDir ? { distDir: isolatedDistDir } : {}),
  ...(isolatedTsconfigPath
    ? { typescript: { tsconfigPath: isolatedTsconfigPath } }
    : {}),
  allowedDevOrigins: ["127.0.0.1"],
  // INTENT: 开发角标（左下角 "N" 圆钮）会压住移动端底栏和侧栏；隐藏后构建 / 运行时错误仍会弹出。
  devIndicators: false,
  poweredByHeader: false,
  // INVARIANT: 控制台不允许被任何页面嵌入——确认框可以被同站页面点击劫持。Admin 自己嵌 Main 的
  //   /internal-preview，那条由 Main 的 frame-ancestors 放行，不受这里影响。
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
  experimental: {
    // Runtime releases are immutable. Keep ISR/fetch entries in memory instead
    // of allowing Next to rewrite .next/server after publication.
    isrFlushToDisk: false,
  },
  output: "standalone",
  outputFileTracingRoot: workspaceRoot,
  outputFileTracingExcludes: {
    "/*": [
      "test-results/**/*",
      "../../.playwright-cli/**/*",
    ],
  },
  // Shared contracts are the only compile-time dependency on another workspace package.
  transpilePackages: ["@idream/shared"],
  turbopack: {
    root: workspaceRoot,
  },
  async rewrites() {
    return [
      {
        source: "/images/:path*",
        destination: `${mainWebURL}/images/:path*`,
      },
    ];
  },
};

export default nextConfig;
