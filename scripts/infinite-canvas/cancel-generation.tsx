import { useSyncExternalStore } from "react";
import { subscribeWithdrawal, withdrawalSeconds } from "@workbench/lib/canvas/cancel-state";
import type { CanvasNodeData } from "@infinite-canvas/shared/canvas/schema/canvas";
import type { CanvasTheme } from "@workbench/lib/canvas-theme";
import type { ViewportTransform } from "@workbench/types/canvas";
import { executeCommand } from "@workbench/lib/plugins/commands";
import { nodeStop } from "@infinite-canvas/plugin-sdk/builtin";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Square } from "lucide-react";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { getCommandErrorMessage } from "@workbench/lib/error-debug";

export function GenerationPhase({ nodeId }: { nodeId: string }) {
  const pending = useSyncExternalStore(subscribeWithdrawal, () => withdrawalSeconds(nodeId) > 0);
  return pending ? "待提交" : "生成中";
}

type ControlProps = {
  theme: CanvasTheme;
  commandOptions: Parameters<typeof executeCommand>[2];
};
type ControlsProps = ControlProps & {
  nodes: CanvasNodeData[];
  viewport: ViewportTransform;
  size: { width: number; height: number };
  isGenerating: (id: string) => boolean;
};

// Anchor the button inside the node at any zoom. When it would be clipped
// or cover a tiny node, move it into the scrollable list above the canvas.
export function GenerationControls({ nodes, viewport, size, isGenerating, ...props }: ControlsProps) {
  const anchored = [];
  const floating = [];
  for (const node of nodes) {
    if (node.metadata?.status !== "loading" || (node.type !== "image" && node.type !== "video") || !isGenerating(node.id)) continue;
    const x = viewport.x + (node.position.x + node.width / 2) * viewport.k;
    const y = viewport.y + (node.position.y + node.height) * viewport.k - 12;
    if (node.width * viewport.k >= 208 && node.height * viewport.k >= 80 &&
        x >= 108 && x <= size.width - 108 && y >= 108 && y <= size.height - 64) {
      anchored.push(
        <div key={node.id} className="absolute -translate-x-1/2 -translate-y-full" style={{ left: x, top: y }}>
          <CancelGeneration node={node} {...props} />
        </div>
      );
    } else {
      floating.push(<CancelGeneration key={node.id} node={node} floating {...props} />);
    }
  }
  if (!anchored.length && !floating.length) return null;
  return (
    <div className="pointer-events-none absolute inset-0 z-[100]">
      {anchored}
      {floating.length > 0 &&
        <div className="pointer-events-auto absolute right-2 top-16 flex max-h-[45%] max-w-full flex-col items-end gap-2 overflow-y-auto p-1">
          {floating}
        </div>}
    </div>
  );
}

function CancelGeneration({ node, theme, commandOptions, floating }: ControlProps & { node: CanvasNodeData; floating?: boolean }) {
  const label = node.metadata?.prompt?.trim() || node.title;
  const seconds = useSyncExternalStore(subscribeWithdrawal, () => withdrawalSeconds(node.id));
  if (!seconds) return null;
  return (
    <Button type="button" data-starai-cancel={node.id} aria-label="撤回提交" variant="outline"
      title={label}
      className="pointer-events-auto h-9 max-w-full shrink-0 gap-2 rounded-full px-3.5 text-xs shadow-md backdrop-blur transition hover:brightness-95"
      style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
      onClick={() => {
        if (!withdrawalSeconds(node.id)) return;
        void executeCommand(nodeStop, { nodeId: node.id }, commandOptions).catch(error => {
          if (!commandOptions.scope.signal.aborted) toast.error(getCommandErrorMessage(error), workbenchMessageOptions.error);
        });
      }}>
      {floating && <span className="max-w-36 truncate border-r pr-2">{node.type === "video" ? "视频" : "图片"} · {label}</span>}
      <Square aria-hidden className="size-3 fill-current text-red-500" />
      撤回提交
      <span className="border-l pl-2 tabular-nums opacity-75">{seconds} 秒后提交</span>
    </Button>
  );
}
