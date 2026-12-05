import { Router, type Response } from 'express';

export function createLegalAndSeoRouter(): Router {
  const router = Router();

  // 1. robots.txt
  router.get('/robots.txt', (_req, res: Response) => {
    const protocol = _req.protocol || 'https';
    const host = _req.get('host') || 'vexokart.com';
    const siteUrl = `${protocol}://${host}`;

    const robotsTxt = `User-agent: *
Allow: /
Disallow: /api/
Disallow: /admin/

Sitemap: ${siteUrl}/sitemap.xml
`;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.send(robotsTxt);
  });

  // 2. sitemap.xml
  router.get('/sitemap.xml', async (_req, res: Response) => {
    const protocol = _req.protocol || 'https';
    const host = _req.get('host') || 'vexokart.com';
    const siteUrl = `${protocol}://${host}`;

    const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${siteUrl}/</loc>
    <changefreq>daily</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc>${siteUrl}/categories</loc>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>
  </url>
  <url>
    <loc>${siteUrl}/privacy-policy</loc>
    <changefreq>monthly</changefreq>
    <priority>0.3</priority>
  </url>
  <url>
    <loc>${siteUrl}/terms-and-conditions</loc>
    <changefreq>monthly</changefreq>
    <priority>0.3</priority>
  </url>
  <url>
    <loc>${siteUrl}/shipping-policy</loc>
    <changefreq>monthly</changefreq>
    <priority>0.3</priority>
  </url>
  <url>
    <loc>${siteUrl}/cancellation-and-returns</loc>
    <changefreq>monthly</changefreq>
    <priority>0.3</priority>
  </url>
  <url>
    <loc>${siteUrl}/contact</loc>
    <changefreq>monthly</changefreq>
    <priority>0.4</priority>
  </url>
</urlset>
`;
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    return res.send(sitemapXml);
  });

  return router;
}
