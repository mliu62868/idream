import type { NextConfig } from "next";
import path from "node:path";

const projectRoot = path.resolve(process.cwd());
const workspaceRoot = path.resolve(projectRoot, "..", "..");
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
  /^\.next-playwright\/playwright-main-(\d+)-([a-f0-9]{8})$/,
);
const isolatedTsconfigMatch = isolatedTsconfigPath?.match(
  /^\.next-playwright\/playwright-config-main-(\d+)-([a-f0-9]{8})\/tsconfig\.json$/,
);

if (isolatedDistDir && !isolatedDistMatch && !sourceDevelopment) {
  throw new Error(
    "IDREAM_NEXT_DIST_DIR must be a Playwright-owned Main directory",
  );
}
if (
  process.env.IDREAM_NEXT_DEVELOPMENT === "1" &&
  !sourceDevelopment
) {
  throw new Error(
    "Main source development must use its dedicated .next-development directory",
  );
}
if (isolatedTsconfigPath && !isolatedTsconfigMatch) {
  throw new Error(
    "IDREAM_NEXT_TSCONFIG must be a Playwright-owned Main config",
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
    "Playwright Main distDir, tsconfig, port, and PW_RUN_ID must identify the same run",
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
  // INTENT: webpack dev 默认 60s 不访问就卸载路由，下次请求要重编译 ~35s。Gen worker 调
  //   内部路由（transport 记录 10s 超时、source snapshot 60s）的间隔常超过 60s，于是图片
  //   生成以 "The operation timed out" / preparation_failed 失败。PM2 开发拓扑里常驻编译结果。
  ...(sourceDevelopment
    ? { onDemandEntries: { maxInactiveAge: 24 * 60 * 60 * 1000, pagesBufferLength: 1_000 } }
    : {}),
  // SPEC: 全站响应带基础安全头。
  // INTENT: 这些头原本写在包根的 proxy.ts 里，但 app 在 src/ 下，Next 只认与 app 同级的
  //   proxy，自 monorepo 迁移起它从未执行过。静态头放在这里不需要额外的请求期运行时；
  //   年龄门与匿名 id 已由服务端（DB 为权威）负责，不再在边缘重复。
  // INVARIANT: 只有 /internal-preview 可以被嵌入，而且只允许 Admin 源嵌入（角色工作区用
  //   iframe 渲染真实前台）；其余页面一律禁止被 frame。
  async headers() {
    // 本机开发时后台可能用 localhost 或 127.0.0.1 打开，二者是不同的源，都放行。
    const adminUrl = process.env.ADMIN_WEB_URL ? new URL(process.env.ADMIN_WEB_URL) : null;
    const loopbackTwin = adminUrl && ["localhost", "127.0.0.1"].includes(adminUrl.hostname)
      ? `${adminUrl.protocol}//${adminUrl.hostname === "localhost" ? "127.0.0.1" : "localhost"}${adminUrl.port ? `:${adminUrl.port}` : ""}`
      : null;
    const adminOrigin = adminUrl ? [adminUrl.origin, loopbackTwin].filter(Boolean).join(" ") : "'none'";
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
      {
        // INTENT: Dictation requires the top-level Chat origin's microphone.
        // Other pages and embedded/cross-origin documents keep capture disabled.
        source: "/chat/:path*",
        headers: [{ key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=()" }],
      },
      {
        source: "/((?!internal-preview/).*)",
        headers: [{ key: "X-Frame-Options", value: "DENY" }],
      },
      {
        source: "/internal-preview/:path*",
        headers: [{ key: "Content-Security-Policy", value: `frame-ancestors ${adminOrigin}` }],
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
      "playwright-report/**/*",
      "src/e2e/**/*",
      "src/**/*.test.*",
      "../../.playwright-cli/**/*",
    ],
  },
  // @idream/shared ships TypeScript source (no build step); transpile it here.
  transpilePackages: ["@idream/shared"],
  turbopack: {
    // Monorepo: trace workspace root one level up so shared package resolves.
    root: workspaceRoot,
  },
};

export default nextConfig;
