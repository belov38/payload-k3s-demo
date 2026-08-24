// Liveness/readiness endpoint for Kubernetes. Intentionally does not touch the database.
export const dynamic = 'force-dynamic'

export function GET() {
  return Response.json({ status: 'ok' })
}
