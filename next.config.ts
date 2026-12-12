import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

/**
 * Content Security Policy without nonces (see node_modules/next/dist/docs/app/guides/
 * content-security-policy.md, "Without Nonces"). Nonces would force every page to render
 * dynamically, which rules out the static shells Cache Components gives us, so inline
 * scripts and styles stay allowed; everything else is locked to this origin. The app loads no
 * third-party scripts, fonts (next/font self-hosts Geist) or images, and may not be framed.
 * React needs 'unsafe-eval' in development only.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  // The Dockerfile builds with SHIPCHECK_STANDALONE=1 to get .next/standalone (server.js plus only
  // the traced dependencies), which shrinks the image from about 1 GB to about 420 MB. Without it,
  // `npm run build && npm start` works as usual (`next start` doesn't support standalone output).
  output: process.env.SHIPCHECK_STANDALONE === "1" ? "standalone" : undefined,
  cacheComponents: true,
  partialPrefetching: true,
  devIndicators: false,
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
