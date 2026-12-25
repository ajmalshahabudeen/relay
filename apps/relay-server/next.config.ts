import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: path.join(__dirname, "../../"),
  transpilePackages: [
    "@workspace/db",
    "@workspace/auth",
    "@workspace/mail",
    "@workspace/ui",
  ],
  serverExternalPackages: ["pg", "@prisma/adapter-pg", "nodemailer"],
  experimental: {
    agentFeedback: true,
  },
  cacheComponents: true,
  partialPrefetching: true,
};

export default nextConfig;
