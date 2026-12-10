import type { NextConfig } from "next";

// Cabeçalhos de segurança (M4): aplicados a todas as rotas.
const headersSeguranca = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  {
    key: "Content-Security-Policy",
    value:
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@citacs/shared"],
  async headers() {
    return [{ source: "/:path*", headers: headersSeguranca }];
  },
  async redirects() {
    return [
      {
        source: "/s",
        destination: "/settings",
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
