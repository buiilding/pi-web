export const dynamic = "force-dynamic";

/** Tell the browser whether this Pi Web instance is a hosted visitor worker. */
export function GET() {
  return Response.json({ enabled: Boolean(process.env.PI_WEB_HOSTED_PROVIDER) }, { headers: { "Cache-Control": "no-store" } });
}
