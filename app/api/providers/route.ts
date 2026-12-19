import { requireSession } from "@/lib/api-auth";
import { logAudit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { usesVirtualHostedStyleByDefault } from "@/lib/storage/client";
import { checkProviderEndpoint } from "@/lib/url-validator";
import { NextResponse } from "next/server";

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

  if (!name || !type || !accessKeyId || !secretAccessKey) {
    return NextResponse.json({ error: "缺少必填字段" }, { status: 400 });
  }

  const normalizedEndpoint = typeof endpoint === "string" ? endpoint.trim() : endpoint;
  const normalizedRegion = typeof region === "string" ? region.trim() : region;

  const endpointError = checkProviderEndpoint(type, normalizedEndpoint);
  if (endpointError) return endpointError;

  const computedForcePathStyle =
    typeof forcePathStyle === "boolean"
      ? forcePathStyle
      : usesVirtualHostedStyleByDefault(type)
        ? false
        : !!normalizedEndpoint;
  const computedDisableChunked = typeof disableChunked === "boolean" ? disableChunked : type === "oss";

  const provider = await prisma.provider.create({
    data: {
      name,
      type,
      accessKeyId,
      secretAccessKey: encrypt(secretAccessKey),
      endpoint: normalizedEndpoint,
      region: normalizedRegion,
      forcePathStyle: computedForcePathStyle,
      disableChunked: computedDisableChunked,
      buckets: {
        create: (buckets || []).map((bucketName: string) => ({
          name: bucketName,
        })),
      },
    },
  });
  await logAudit({
    action: "PROVIDER_CREATE",
    description: `添加存储商 ${name}`,
    userId: session.user.id,
    username: session.user.name || "unknown",
    providerName: name,
    providerId: provider.id,
    req,
  });

  return NextResponse.json({ id: provider.id, name: provider.name });
}
