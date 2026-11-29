// Container health check: the API answers and reaches the database (a challenge costs one HMAC and
// one small query, and stores nothing). Exit code 0 = healthy.

const port = Number(process.env.PORT || 8080);
try {
  const res = await fetch(`http://127.0.0.1:${port}/api/auth/challenge`, { signal: AbortSignal.timeout(4000) });
  process.exit(res.ok ? 0 : 1);
} catch {
  process.exit(1);
}
