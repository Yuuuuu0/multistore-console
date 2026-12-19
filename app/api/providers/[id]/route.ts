import { requireSession } from "@/lib/api-auth";
import { logAudit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { usesVirtualHostedStyleByDefault } from "@/lib/storage/client";
import { checkProviderEndpoint, normalizeEndpointInput } from "@/lib/url-validator";
import { NextResponse } from "next/server";

/** 清洗并去重用户提交的存储桶名称列表。 */
function sanitizeBucketNames(buckets: unknown): string[] {
  if (!Array.isArray(buckets)) return [];
  return Array.from(
    new Set(
      buckets
        .filter((b): b is string => typeof b === "string")
        .map((b) => b.trim().replace(/^s3:\/\//i, "").replace(/^\/+|\/+$/g, ""))
        .filter(Boolean)
    )
  );
}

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
  if (name !== undefined && (typeof name !== "string" || !name.trim())) {
    return NextResponse.json({ error: "名称不能为空" }, { status: 400 });
  }
  if (accessKeyId !== undefined && (typeof accessKeyId !== "string" || !accessKeyId.trim())) {
    return NextResponse.json({ error: "Access Key ID 不能为空" }, { status: 400 });
  }
  if (
    (endpoint !== undefined && endpoint !== null && typeof endpoint !== "string") ||
    (region !== undefined && region !== null && typeof region !== "string")
  ) {
    return NextResponse.json({ error: "Endpoint 或 Region 参数格式无效" }, { status: 400 });
  }

  const normalizedName = typeof name === "string" ? name.trim() : undefined;
  const normalizedType = typeof type === "string" ? type.trim() : undefined;
  const normalizedAccessKeyId = typeof accessKeyId === "string" ? accessKeyId.trim() : undefined;
  const normalizedSecretAccessKey = typeof secretAccessKey === "string" ? secretAccessKey.trim() : "";
  const normalizedEndpoint =
    typeof endpoint === "string" ? normalizeEndpointInput(endpoint) : endpoint;
  const normalizedRegion = typeof region === "string" ? region.trim() : region;
  const effectiveType = normalizedType ?? existing.type;
  const effectiveEndpoint = normalizedEndpoint !== undefined ? normalizedEndpoint : existing.endpoint;

  const endpointError = checkProviderEndpoint(effectiveType, effectiveEndpoint);
  if (endpointError) return endpointError;

  const data: Record<string, unknown> = {
    type: effectiveType,
  };
  if (normalizedName !== undefined) data.name = normalizedName;
  if (normalizedAccessKeyId !== undefined) data.accessKeyId = normalizedAccessKeyId;
  if (normalizedEndpoint !== undefined) data.endpoint = normalizedEndpoint;
  if (normalizedRegion !== undefined) data.region = normalizedRegion;
  if (normalizedSecretAccessKey) data.secretAccessKey = encrypt(normalizedSecretAccessKey);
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
    const cleanedBuckets = sanitizeBucketNames(buckets);
    // 删除旧的 buckets
    await prisma.bucket.deleteMany({ where: { providerId: id } });
    // 创建新的 buckets
    if (cleanedBuckets.length > 0) {
      await prisma.bucket.createMany({
        data: cleanedBuckets.map((bucketName) => ({
          providerId: id,
          name: bucketName,
        })),
      });
    }
  }

  await prisma.provider.update({ where: { id }, data });

  await logAudit({
    action: "PROVIDER_UPDATE",
    description: `更新存储商 ${normalizedName || id}`,
    userId: session.user.id,
    username: session.user.name || "unknown",
    providerId: id,
    providerName: normalizedName,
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
