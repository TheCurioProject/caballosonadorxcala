import type { MetadataRoute } from 'next';

const siteUrl = 'https://casadelcaballosonador.com';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: [
          '/admin/',
          '/api/',
          '/api/admin/',
          '/cala/',
          // Server-rendered per visit (payment check): nothing to index there.
          '/es/checkout/',
          '/en/checkout/',
        ],
      },
    ],
    sitemap: `${siteUrl}/sitemap.xml`,
    host: siteUrl,
  };
}
