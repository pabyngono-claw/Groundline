// Map of site photos across every project the person can open (admins: all projects).
import { json, route } from './http.js';

route('GET', '/api/photos/map', async (req, env, ctx, { user, url }) => {
  const admin = user.role === 'admin';
  const where = ['p.lat IS NOT NULL'], args = [];
  if (!admin) { where.push('p.job_id IN (SELECT job_id FROM members WHERE user_id = ?)'); args.push(user.id); }
  const jobId = Number(url.searchParams.get('jobId')) || 0;
  if (jobId) { where.push('p.job_id = ?'); args.push(jobId); }
  const days = Number(url.searchParams.get('days')) || 0;
  if (days > 0 && days <= 3650) { where.push('p.created_at >= ?'); args.push(new Date(Date.now() - days * 864e5).toISOString()); }
  const { results } = await env.DB.prepare(`SELECT p.id, p.job_id, j.name AS job_name, p.lat, p.lng, p.location_source, p.taken_at, p.created_at, u.name AS user_name,
      (SELECT body FROM messages WHERE photo_id = p.id LIMIT 1) AS caption
    FROM photos p JOIN jobs j ON j.id = p.job_id JOIN users u ON u.id = p.user_id
    WHERE ${where.join(' AND ')} ORDER BY p.id DESC LIMIT 2000`).bind(...args).all();
  return json({ photos: results.map((p) => ({ ...p, url: `/api/photos/${p.id}` })) });
}, { key: true });
