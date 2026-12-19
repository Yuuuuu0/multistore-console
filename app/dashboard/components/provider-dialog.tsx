"use client";

import { CheckSquare, Cloud, Loader2, Plus, Server, Square } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  normalizeEndpointInput,
  parseVolcengineTosEndpoint,
} from "@/lib/endpoint-utils";

import type { Provider, ProviderFormData } from "../lib/file-utils";

type ProviderDialogProps = {
  open: boolean;
  provider: Provider | null;
  formData: ProviderFormData;
  availableBuckets: string[];
  selectedBuckets: string[];
  manualBucketInput: string;
  testingConnection: boolean;
  onClose: () => void;
  onSubmit: () => void;
  onTestConnection: () => void;
  onFormDataChange: (next: ProviderFormData) => void;
  onToggleBucket: (bucket: string) => void;
  onAddBuckets: (buckets: string[]) => void;
  onManualBucketInputChange: (value: string) => void;
  onCommitManualBucket: () => void;
};

/** 根据存储商类型返回对应的 Endpoint 示例占位提示。 */
function getEndpointPlaceholder(type: string): string {
  switch (type) {
    case "tos":
      return "https://tos-s3-cn-beijing.volces.com";
    case "cos":
      return "https://cos.ap-guangzhou.myqcloud.com";
    case "oss":
      return "https://oss-cn-hangzhou.aliyuncs.com";
    case "custom":
      return "https://s3.example.com";
    default:
      return "可选，留空使用 AWS 默认端点";
  }
}

/**
 * 存储商节点添加与编辑配置对话框
 */
export function ProviderDialog({
  open,
  provider,
  formData,
  availableBuckets,
  selectedBuckets,
  manualBucketInput,
  testingConnection,
  onClose,
  onSubmit,
  onTestConnection,
  onFormDataChange,
  onToggleBucket,
  onAddBuckets,
  onManualBucketInputChange,
  onCommitManualBucket,
}: ProviderDialogProps) {
  const autoInferRegion = formData.type === "oss" || formData.type === "tos";
  const allBuckets = Array.from(new Set([...availableBuckets, ...selectedBuckets]));
  const hasAnyTargetBucket = selectedBuckets.length > 0 || manualBucketInput.trim().length > 0;

  function handleEndpointBlur() {
    const raw = formData.endpoint.trim();
    if (!raw) return;
    const tosParsed = parseVolcengineTosEndpoint(raw);
    if (tosParsed) {
      if (tosParsed.endpoint !== formData.endpoint || formData.type !== "tos") {
        onFormDataChange({
          ...formData,
          type: "tos",
          endpoint: tosParsed.endpoint,
        });
      }
      if (tosParsed.extractedBucket) {
        onAddBuckets([tosParsed.extractedBucket]);
      }
      return;
    }
    const normalized = normalizeEndpointInput(raw);
    if (normalized !== formData.endpoint) {
      onFormDataChange({ ...formData, endpoint: normalized });
    }
  }

  return (
    <Dialog open={open} onOpenChange={(nextOpen: boolean) => !nextOpen && onClose()}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] flex flex-col gap-0 p-0 overflow-hidden">
        <DialogHeader className="px-6 py-4 border-b bg-muted/30">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-md bg-primary/15 text-primary flex items-center justify-center shrink-0">
              <Server className="w-4 h-4" />
            </div>
            <div>
              <DialogTitle className="text-base font-semibold">
                {provider ? "编辑存储商节点" : "添加存储商节点"}
              </DialogTitle>
              <DialogDescription className="text-xs mt-0.5">
                配置 S3 / OSS / COS / TOS 访问凭证并挂载需要纳管的存储桶
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit();
          }}
          className="flex-1 overflow-y-auto p-6 space-y-4 text-xs"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium">节点名称 *</label>
              <Input
                value={formData.name}
                onChange={(e) =>
                  onFormDataChange({ ...formData, name: e.target.value })
                }
                placeholder="例如：生产环境火山云 TOS"
                required
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium">协议类型 *</label>
              <select
                className="w-full h-9 border border-input rounded-md px-3 py-1 text-sm bg-transparent dark:bg-input/30 outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
                value={formData.type}
                onChange={(e) =>
                  onFormDataChange({ ...formData, type: e.target.value })
                }
              >
                <option value="s3">AWS S3</option>
                <option value="oss">阿里云 OSS</option>
                <option value="cos">腾讯云 COS</option>
                <option value="tos">火山云 TOS</option>
                <option value="custom">其他 S3 兼容</option>
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium">Access Key ID *</label>
            <Input
              value={formData.accessKeyId}
              onChange={(e) =>
                onFormDataChange({ ...formData, accessKeyId: e.target.value })
              }
              placeholder="输入 Access Key ID"
              className="font-mono"
              required
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium">
              Secret Access Key {provider ? "(留空保持不变)" : "*"}
            </label>
            <Input
              type="password"
              value={formData.secretAccessKey}
              onChange={(e) =>
                onFormDataChange({
                  ...formData,
                  secretAccessKey: e.target.value,
                })
              }
              placeholder={provider ? "••••••••••••" : "输入 Secret Access Key"}
              className="font-mono"
              required={!provider}
            />
            {formData.type === "tos" && (
              <p className="text-[11px] text-muted-foreground leading-snug">
                直接填写火山云控制台原始 Secret Access Key，无需做 Base64 解码
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium">
                Endpoint {formData.type === "tos" && "*"}
              </label>
              <Input
                value={formData.endpoint}
                onChange={(e) =>
                  onFormDataChange({ ...formData, endpoint: e.target.value })
                }
                onBlur={handleEndpointBlur}
                placeholder={getEndpointPlaceholder(formData.type)}
                className="font-mono text-xs"
                required={formData.type === "tos"}
              />
              {formData.type === "tos" && (
                <p className="text-[11px] text-muted-foreground leading-snug">
                  填写 S3 兼容域名（如 tos-s3-cn-beijing.volces.com）；粘贴桶域名会自动提取地域与桶名
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium">
                Region {formData.type === "oss" && "(OSS 可选)"}
                {formData.type === "tos" && "(TOS 可选)"}
              </label>
              <Input
                value={formData.region}
                onChange={(e) =>
                  onFormDataChange({ ...formData, region: e.target.value })
                }
                placeholder={
                  autoInferRegion
                    ? "可从 Endpoint 自动推断"
                    : formData.type === "cos"
                      ? "例如：ap-guangzhou"
                      : "例如：us-east-1"
                }
                className="font-mono text-xs"
              />
            </div>
          </div>

          <div className="space-y-2.5 rounded-lg border bg-muted/20 p-3">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium">纳管存储桶 *</label>
              <Badge variant="secondary" className="font-mono text-[10px]">
                已选择 {selectedBuckets.length} 个存储桶
              </Badge>
            </div>

            <div className="flex items-center gap-2">
              <Input
                value={manualBucketInput}
                onChange={(e) => onManualBucketInputChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    onCommitManualBucket();
                  }
                }}
                placeholder="手动输入存储桶名称（无全局列桶权限时直接填写）"
                className="h-8 font-mono text-xs bg-background"
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={onCommitManualBucket}
                disabled={!manualBucketInput.trim()}
                className="h-8 px-3 text-xs shrink-0"
              >
                <Plus className="w-3.5 h-3.5 mr-1" />
                添加
              </Button>
            </div>

            {allBuckets.length > 0 ? (
              <div className="max-h-40 overflow-y-auto border rounded-md bg-background p-1.5 space-y-1">
                {allBuckets.map((bucket) => {
                  const checked = selectedBuckets.includes(bucket);
                  return (
                    <button
                      key={bucket}
                      type="button"
                      onClick={() => onToggleBucket(bucket)}
                      className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded text-left text-xs font-mono transition-colors ${
                        checked
                          ? "bg-primary/10 text-foreground font-medium"
                          : "hover:bg-muted text-muted-foreground"
                      }`}
                    >
                      {checked ? (
                        <CheckSquare className="w-3.5 h-3.5 text-primary shrink-0" />
                      ) : (
                        <Square className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span className="truncate">{bucket}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                支持在上方输入框手动输入存储桶名称（适用于仅单桶权限的子账号），或点击下方按钮自动拉取
              </p>
            )}
          </div>

          <div className="pt-0.5">
            <Button
              type="button"
              variant="outline"
              onClick={onTestConnection}
              disabled={
                testingConnection ||
                !formData.accessKeyId.trim() ||
                !formData.secretAccessKey.trim() ||
                (formData.type === "tos" && !formData.endpoint.trim())
              }
              className="w-full h-9 text-xs"
            >
              {testingConnection ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 mr-2 animate-spin" />
                  连接测试中...
                </>
              ) : (
                <>
                  <Cloud className="w-3.5 h-3.5 mr-2 text-primary" />
                  {hasAnyTargetBucket
                    ? "测试连接（支持按已填存储桶验证权限）"
                    : "测试连接并获取存储桶"}
                </>
              )}
            </Button>
          </div>

          <DialogFooter className="pt-3 border-t flex gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              className="flex-1"
            >
              取消
            </Button>
            <Button type="submit" className="flex-1">
              {provider ? "更新" : "添加"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
