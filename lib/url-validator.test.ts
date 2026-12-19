import { describe, expect, it } from "vitest";

import {
  checkEndpoint,
  checkProviderEndpoint,
  normalizeEndpointInput,
  parseVolcengineTosEndpoint,
  validateEndpoint,
  validateProviderEndpoint,
} from "./url-validator";
import { parseBucketInputList } from "./endpoint-utils";

describe("url-validator", () => {
  it("空 endpoint 返回 null（安全）", () => {
    expect(validateEndpoint("")).toBeNull();
    expect(validateEndpoint(null as unknown as string)).toBeNull();
  });

  it("合法公网 S3 endpoint 返回 null", () => {
    expect(validateEndpoint("https://s3.amazonaws.com")).toBeNull();
    expect(validateEndpoint("https://oss-cn-hangzhou.aliyuncs.com")).toBeNull();
    expect(validateEndpoint("https://tos-s3-cn-beijing.volces.com")).toBeNull();
    expect(validateEndpoint("https://tos-s3-cn-shanghai.ivolces.com")).toBeNull();
    expect(validateEndpoint("https://tos-s3-ap-southeast-1.bytepluses.com")).toBeNull();
    expect(validateEndpoint("https://tos-s3-ap-southeast-1.ibytepluses.com")).toBeNull();
    expect(validateEndpoint("http://minio.example.com:9000")).toBeNull();
  });

  it("私有 IP 地址返回错误", () => {
    expect(validateEndpoint("http://127.0.0.1")).toContain("不允许");
    expect(validateEndpoint("http://10.0.0.1")).toContain("不允许");
    expect(validateEndpoint("http://172.16.0.1")).toContain("不允许");
    expect(validateEndpoint("http://192.168.1.1")).toContain("不允许");
    expect(validateEndpoint("http://169.254.169.254")).toContain("不允许");
  });

  it("被禁止主机名返回错误", () => {
    expect(validateEndpoint("http://localhost")).toContain("不允许");
    expect(validateEndpoint("http://metadata.google.internal")).toContain("不允许");
  });

  it("无效 URL 返回错误", () => {
    expect(validateEndpoint("not-a-url")).toBe("无效的 Endpoint URL 格式");
  });

  it("非 http/https 协议返回错误", () => {
    expect(validateEndpoint("ftp://example.com")).toContain("不允许的协议");
  });

  it("checkEndpoint: 安全地址返回 null", () => {
    expect(checkEndpoint("https://s3.amazonaws.com")).toBeNull();
  });

  it("checkEndpoint: 非法地址返回 400 响应", async () => {
    const res = checkEndpoint("http://127.0.0.1");

    expect(res).not.toBeNull();
    expect(res?.status).toBe(400);
    const body = await res?.json();
    expect(body.error).toContain("不允许");
  });

  it("火山云 TOS 原生协议域名返回明确引导错误", () => {
    const err = validateEndpoint("https://tos-cn-beijing.volces.com");
    expect(err).toContain("https://tos-s3-cn-beijing.volces.com");
    expect(validateEndpoint("https://tos-cn-shanghai.ivolces.com")).toContain(
      "https://tos-s3-cn-shanghai.ivolces.com"
    );
    expect(validateEndpoint("https://tos-ap-southeast-1.bytepluses.com")).toContain(
      "https://tos-s3-ap-southeast-1.bytepluses.com"
    );
    expect(validateEndpoint("https://tos-ap-southeast-1.ibytepluses.com")).toContain(
      "https://tos-s3-ap-southeast-1.ibytepluses.com"
    );
  });

  it("validateProviderEndpoint / checkProviderEndpoint: 火山云 TOS 要求非空 S3 兼容 Endpoint", async () => {
    expect(validateProviderEndpoint("s3", "")).toBeNull();
    expect(validateProviderEndpoint("tos", "")).toContain("必须填写 S3 兼容 Endpoint");
    expect(validateProviderEndpoint("tos", "   ")).toContain("必须填写 S3 兼容 Endpoint");
    expect(validateProviderEndpoint("tos", "https://tos-s3-cn-beijing.volces.com")).toBeNull();

    const badRes = checkProviderEndpoint("tos", "");
    expect(badRes?.status).toBe(400);
    expect((await badRes?.json()).error).toContain("火山云 TOS");
  });

  it("火山云桶访问域名（S3 桶域名与原生桶域名）校验拦截并支持前端解析提取", () => {
    expect(validateEndpoint("https://my-bucket.tos-s3-cn-beijing.volces.com")).toContain(
      "https://tos-s3-cn-beijing.volces.com"
    );
    expect(validateEndpoint("https://my-bucket.tos-cn-beijing.volces.com")).toContain(
      "https://tos-s3-cn-beijing.volces.com"
    );

    expect(normalizeEndpointInput(" tos-s3-cn-beijing.volces.com/ ")).toBe(
      "https://tos-s3-cn-beijing.volces.com"
    );
    expect(validateProviderEndpoint("tos", "tos-s3-cn-beijing.volces.com")).toBeNull();

    expect(parseVolcengineTosEndpoint("my-bucket.tos-cn-beijing.volces.com")).toEqual({
      endpoint: "https://tos-s3-cn-beijing.volces.com",
      region: "cn-beijing",
      extractedBucket: "my-bucket",
      wasNativeDomain: true,
    });
    expect(parseVolcengineTosEndpoint("https://my-bucket.tos-s3-cn-shanghai.volces.com")).toEqual({
      endpoint: "https://tos-s3-cn-shanghai.volces.com",
      region: "cn-shanghai",
      extractedBucket: "my-bucket",
      wasNativeDomain: false,
    });
    expect(parseBucketInputList(" s3://bucket-a/ , bucket-b，/bucket-a/ ")).toEqual([
      "bucket-a",
      "bucket-b",
    ]);

    expect(
      validateProviderEndpoint("s3", {
        protocol: "http:",
        hostname: "169.254.169.254",
        path: "/latest/meta-data/",
      })
    ).toBe("无效的 Endpoint URL 格式");
  });
});
