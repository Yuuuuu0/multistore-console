import { requireSession } from "@/lib/api-auth";
import { logAudit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { usesVirtualHostedStyleByDefault } from "@/lib/storage/client";
import { checkProviderEndpoint } from "@/lib/url-validator";
import { NextResponse } from "next/server";

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const [session, authError] = await requireSession();
  if (authError) return authError;

  const { id } = await params;
  const { name, type, accessKeyId, secretAccessKey, endpoint, region, forcePathStyle, disableChunked, buckets } =
    await req.json();

  const existing = await prisma.provider.findUnique({
    where: { id },
    select: { type: true, endpoint: true },
  });
  if (!existing) {
    return NextResponse.json({ error: "存储商不存在" }, { status: 404 });
  }

  if (type !== undefined && (typeof type !== "string" || !type.trim())) {
    return NextResponse.json({ error: "无效的存储商类型" }, { status: 400 });
  }

  const normalizedType = typeof type === "string" ? type.trim() : undefined;
  const normalizedEndpoint = typeof endpoint === "string" ? endpoint.trim() : endpoint;
  const normalizedRegion = typeof region === "string" ? region.trim() : region;
  const effectiveType = normalizedType ?? existing.type;
  const effectiveEndpoint = normalizedEndpoint !== undefined ? normalizedEndpoint : existing.endpoint;

  const endpointError = checkProviderEndpoint(effectiveType, effectiveEndpoint);
  if (endpointError) return endpointError;

  const data: Record<string, unknown> = {
    name,
    type: effectiveType,
    accessKeyId,
    endpoint: normalizedEndpoint,
    region: normalizedRegion,
  };
  if (secretAccessKey) data.secretAccessKey = encrypt(secretAccessKey);
  if (typeof forcePathStyle === "boolean") {
    data.forcePathStyle = forcePathStyle;
  } else if (normalizedType && normalizedType !== existing.type) {
    data.forcePathStyle = usesVirtualHostedStyleByDefault(normalizedType) ? false : !!effectiveEndpoint;
  }
  if (typeof disableChunked === "boolean") {
    data.disableChunked = disableChunked;
  } else if (normalizedType && normalizedType !== existing.type) {
    data.disableChunked = normalizedType === "oss";
  }

  // 更新 buckets
  if (Array.isArray(buckets)) {
    // 删除旧的 buckets
    await prisma.bucket.deleteMany({ where: { providerId: id } });
    // 创建新的 buckets
    await prisma.bucket.createMany({
      data: buckets.map((bucketName: string) => ({
        providerId: id,
        name: bucketName,
      })),
    });
  }

  await prisma.provider.update({ where: { id }, data });

  await logAudit({
    action: "PROVIDER_UPDATE",
    description: `更新存储商 ${name || id}`,
    userId: session.user.id,
    username: session.user.name || "unknown",
    providerId: id,
    providerName: name,
    req,
  });

  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const [session, authError] = await requireSession();
  if (authError) return authError;

  const { id } = await params;
  await prisma.provider.delete({ where: { id } });

  await logAudit({
    action: "PROVIDER_DELETE",
    description: `删除存储商 ${id}`,
    userId: session.user.id,
    username: session.user.name || "unknown",
    providerId: id,
    req,
  });

  return NextResponse.json({ ok: true });
}
