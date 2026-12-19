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

export async function GET() {
  const [, authError] = await requireSession();
  if (authError) return authError;

  const providers = await prisma.provider.findMany({
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      name: true,
      type: true,
      accessKeyId: true,
      endpoint: true,
      region: true,
      forcePathStyle: true,
      disableChunked: true,
      createdAt: true,
      buckets: {
        select: {
          id: true,
          name: true,
        },
      },
    },
  });
  return NextResponse.json(providers);
}

export async function POST(req: Request) {
  const [session, authError] = await requireSession();
  if (authError) return authError;

  const { name, type, accessKeyId, secretAccessKey, endpoint, region, forcePathStyle, disableChunked, buckets } =
    await req.json();

  const normalizedName = typeof name === "string" ? name.trim() : "";
  const normalizedType = typeof type === "string" ? type.trim() : "";
  const normalizedAccessKeyId = typeof accessKeyId === "string" ? accessKeyId.trim() : "";
  const normalizedSecretAccessKey = typeof secretAccessKey === "string" ? secretAccessKey.trim() : "";

  if (!normalizedName || !normalizedType || !normalizedAccessKeyId || !normalizedSecretAccessKey) {
    return NextResponse.json({ error: "缺少必填字段" }, { status: 400 });
  }

  if (
    (endpoint !== undefined && endpoint !== null && typeof endpoint !== "string") ||
    (region !== undefined && region !== null && typeof region !== "string")
  ) {
    return NextResponse.json({ error: "Endpoint 或 Region 参数格式无效" }, { status: 400 });
  }

  const normalizedEndpoint = typeof endpoint === "string" ? normalizeEndpointInput(endpoint) : null;
  const normalizedRegion = typeof region === "string" ? region.trim() : null;

  const endpointError = checkProviderEndpoint(normalizedType, normalizedEndpoint);
  if (endpointError) return endpointError;

  const computedForcePathStyle =
    typeof forcePathStyle === "boolean"
      ? forcePathStyle
      : usesVirtualHostedStyleByDefault(normalizedType)
        ? false
        : !!normalizedEndpoint;
  const computedDisableChunked =
    typeof disableChunked === "boolean" ? disableChunked : normalizedType === "oss";
  const cleanedBuckets = sanitizeBucketNames(buckets);

  const provider = await prisma.provider.create({
    data: {
      name: normalizedName,
      type: normalizedType,
      accessKeyId: normalizedAccessKeyId,
      secretAccessKey: encrypt(normalizedSecretAccessKey),
      endpoint: normalizedEndpoint,
      region: normalizedRegion,
      forcePathStyle: computedForcePathStyle,
      disableChunked: computedDisableChunked,
      buckets: {
        create: cleanedBuckets.map((bucketName) => ({
          name: bucketName,
        })),
      },
    },
  });
  await logAudit({
    action: "PROVIDER_CREATE",
    description: `添加存储商 ${normalizedName}`,
    userId: session.user.id,
    username: session.user.name || "unknown",
    providerName: normalizedName,
    providerId: provider.id,
    req,
  });

  return NextResponse.json({ id: provider.id, name: provider.name });
}
