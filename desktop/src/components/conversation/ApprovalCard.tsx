import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { useHarnessActions } from "../../state/store";
import type { ApprovalNode } from "../../types/harness";
import { Chip } from "../../ui/primitives/Chip";
import { Text } from "../../ui/primitives/Text";
import { Button } from "../../ui/primitives/Button";
import { Panel, PanelBody, PanelFooter, PanelHeader } from "../../ui/composites/Panel";

const DECISION_LABEL: Record<string, string> = {
  accept: "已允许一次",
  decline: "已拒绝",
  accept_session: "已记住：始终允许（本工作区）",
  cancel: "已取消运行",
};

export function ApprovalCard({ node }: { node: ApprovalNode }) {
  const { adapter, dispatch } = useHarnessActions();
  const waiting = node.status === "waiting";

  const decide = (decision: "accept" | "decline" | "accept_session") => {
    const sent = adapter.decide(node.approvalId, decision);
    if (!sent) {
      // Server already gave up on this approval (timeout/cancel):
      // show it as declined instead of a fake "已允许".
      dispatch({
        type: "ui/resolve_approval",
        approvalId: node.approvalId,
        decision: "decline",
      });
      toast.error("该审批已过期，服务端已自动拒绝");
      return;
    }
    dispatch({
      type: "ui/resolve_approval",
      approvalId: node.approvalId,
      decision,
    });
  };

  return (
    <Panel className="my-2">
      <PanelHeader
        icon={AlertTriangle}
        title="需要确认"
        meta={node.toolName}
        trailing={node.danger ? <Chip tone="danger">危险</Chip> : undefined}
      />

      <PanelBody>
        <Text as="p" size="body" tone="primary" className="font-code">
          {node.reason}
        </Text>
      </PanelBody>

      {waiting ? (
        <PanelFooter>
          <Button size="sm" variant="primary" onClick={() => decide("accept")}>
            允许一次
          </Button>
          <Button size="sm" variant="secondary" onClick={() => decide("decline")}>
            拒绝
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => decide("accept_session")}
            title="按本次操作的范围（如某个 git 子命令、这段脚本内容）记住并保存到本工作区，跨会话生效"
          >
            始终允许（本工作区）
          </Button>
        </PanelFooter>
      ) : (
        <PanelFooter>
          <Text size="meta" tone="muted">
            {node.decision ? DECISION_LABEL[node.decision] ?? node.decision : "已处理"}
          </Text>
        </PanelFooter>
      )}
    </Panel>
  );
}
