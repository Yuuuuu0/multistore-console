import { requireSession } from "@/lib/api-auth";
import { prisma } from "@/lib/db";
import { getStorageAdapter } from "@/lib/storage";
import { isPermissionAccessDenied } from "@/lib/storage/client";
import { toErrorMessage } from "@/lib/errors";
import { NextResponse } from "next/server";

export async function GET(_req: Request, { params }: { params: Promise<{ providerId: string }> }) {
  const [, authError] = await requireSession();
  if (authError) return authError;

  const { providerId } = await params;
  try {
    const adapter = await getStorageAdapter(providerId);
    const buckets = await adapter.listBuckets();
    return NextResponse.json({ buckets });
  } catch (e: unknown) {
    if (isPermissionAccessDenied(e)) {
      const savedBuckets = await prisma.bucket.findMany({
        where: { providerId },
        select: { name: true },
      });
      if (savedBuckets.length > 0) {
        return NextResponse.json({ buckets: savedBuckets.map((b) => b.name) });
      }
    }
    console.error(`[buckets] Provider ${providerId} 错误:`, e);
    return NextResponse.json({ error: toErrorMessage(e) || "加载存储桶失败" }, { status: 500 });
  }
}
