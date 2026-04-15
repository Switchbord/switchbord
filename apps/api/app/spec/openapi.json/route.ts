import { NextResponse } from 'next/server';

export const dynamic = 'force-static';

export async function GET() {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  try {
    const spec = readFileSync(join(process.cwd(), 'public', 'openapi.json'), 'utf-8');
    return new Response(spec, {
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=3600',
      },
    });
  } catch {
    return NextResponse.json({ error: 'spec not found' }, { status: 404 });
  }
}
