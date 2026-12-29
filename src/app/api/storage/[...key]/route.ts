import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  _req: NextRequest,
  { params }: { params: { key: string[] } }
) {
  const key = params.key.map(decodeURIComponent).join('/');
  const file = await prisma.storedFile.findUnique({
    where: { key },
    select: { data: true, contentType: true },
  });
  if (!file) return new NextResponse(null, { status: 404 });

  return new NextResponse(file.data, {
    headers: {
      'Content-Type': file.contentType,
      'Cache-Control': 'public, max-age=31536000, immutable',
    },
  });
}
