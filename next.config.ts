import type { NextConfig } from "next";
import { fileURLToPath } from "node:url";

// Pin the workspace root to this project — a stray parent lockfile
// (~/package-lock.json) otherwise makes Next infer the wrong root.
const projectRoot = fileURLToPath(new URL(".", import.meta.url));

const nextConfig: NextConfig = {
  turbopack: { root: projectRoot },
  outputFileTracingRoot: projectRoot,
  // pdfkit reads its own data files from node_modules at runtime; load it with
  // Node's require rather than bundling it.
  serverExternalPackages: ["pdfkit"],
  // The payslip PDF reads its embedded font and the logo from disk.
  outputFileTracingIncludes: {
    "/api/payslips/**": ["./lib/hr/payslip-pdf/fonts/*.ttf", "./public/signature/datagami-logo.png"],
  },
};

export default nextConfig;
