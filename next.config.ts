import type { NextConfig } from "next";

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(self)' },
  { key: 'X-DNS-Prefetch-Control', value: 'on' },
];

const nextConfig: NextConfig = {
  trailingSlash: true,
  compress: true,
  allowedDevOrigins: ['localhost', '127.0.0.1'],
  // Prisma/pg stay outside the webpack bundle so the Cloudflare build (OpenNext)
  // picks their workerd builds (WebAssembly engine, Workers sockets).
  serverExternalPackages: ['@prisma/client', '.prisma/client', '@cala/site-postgres', '@prisma/adapter-pg', 'pg', 'prisma', 'node-ical'],
  images: {
    unoptimized: true,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'res.cloudinary.com',
      },
    ],
    formats: ['image/avif', 'image/webp'],
    deviceSizes: [375, 640, 750, 828, 1080, 1200, 1920, 2048],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
  },
  async redirects() {
    // "Chacala Writers Group" became "Retiros" (2026-11-21).
    return [
      { source: '/:lang(es|en)/writers-group', destination: '/:lang/retiros/', permanent: true },
      { source: '/writers-group', destination: '/es/retiros/', permanent: true },
      { source: '/admin/writers-group', destination: '/admin/retiros/', permanent: false },
    ];
  },
  async headers() {
    return [
      {source: '/((?!cala/disponibilidad/).*)', headers: [{key:'X-Frame-Options',value:'SAMEORIGIN'}]},
      { source: '/admin/:path*', headers: [
        { key: 'Cache-Control', value: 'private, no-store' },
        { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
      ] },
      { source: '/api/:path*', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
      {
        source: '/(.*)',
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
