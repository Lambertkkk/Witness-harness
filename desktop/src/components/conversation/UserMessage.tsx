import { memo, useState } from "react";
import type { FileAttachment, UserNode } from "../../types/harness";
import { openPreview } from "../../lib/previewBridge";
import { useHarness } from "../../state/store";
import { Block } from "../layout/Block";
import { FileRefChip } from "./FileRefChip";
import { MessageActions } from "./MessageActions";

function toFileUrl(path: string): string {
  if (/^file:\/\//i.test(path)) return path;
  const slashed = path.replace(/\\/g, "/");
  const encoded = slashed
    .replace(/ /g, "%20")
    .replace(/#/g, "%23")
    .replace(/\?/g, "%3F");
  return encoded.startsWith("/") ? `file://${encoded}` : `file:///${encoded}`;
}

function isAbsolutePath(p: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith("\\\\") || p.startsWith("/");
}

/**
 * One sent image in the transcript. History replay carries the bytes
 * inline (`dataUrl`) because the original file may have moved; a live
 * send points at the real file. Either way the picture itself stays
 * visible in the conversation, not just its name. Load failure (file
 * deleted) falls back to the plain file chip so nothing silently
 * vanishes.
 */
function SentImage({
  attachment,
  cwd,
}: {
  attachment: FileAttachment;
  cwd?: string;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return <FileRefChip path={attachment.path} kind="image" />;
  }
  const src = attachment.dataUrl
    ? attachment.dataUrl
    : toFileUrl(
        isAbsolutePath(attachment.path) || /^file:\/\//i.test(attachment.path)
          ? attachment.path
          : cwd
            ? `${cwd.replace(/[\\/]+$/, "")}/${attachment.path}`
            : attachment.path,
      );
  const canPreview = !attachment.dataUrl && isAbsolutePath(attachment.path);
  const img = (
    <img
      src={src}
      loading="lazy"
      decoding="async"
      alt={attachment.name}
      title={attachment.dataUrl ? attachment.name : attachment.path}
      className="max-h-56 max-w-full rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-elevated)] object-contain"
      onError={() => setFailed(true)}
    />
  );
  if (!canPreview) return img;
  return (
    <button
      type="button"
      className="cursor-pointer transition-opacity hover:opacity-90"
      title={attachment.path}
      onClick={() => openPreview(attachment.path)}
    >
      {img}
    </button>
  );
}

// Memoized by node identity (like AssistantMessage): the transcript
// root re-renders on every streamed token, and whether a user bubble
// (image thumbs included) re-renders too used to depend on reducer
// object identity alone. Session cwd is immutable within a session
// and nodes are cleared on switch, so the identity compare is safe.
export const UserMessage = memo(
  function UserMessage({
    node,
    onRetry,
  }: {
    node: UserNode;
    onRetry?: () => void;
  }) {
  const { state } = useHarness();
  const cwd = state.activeId ? state.sessions[state.activeId]?.cwd : undefined;
  const images = node.attachments.filter((a) => a.kind === "image");
  const files = node.attachments.filter((a) => a.kind !== "image");
  const hasText = node.text.trim().length > 0;
  return (
    <div className="group/msg flex flex-col items-end gap-0.5">
      {/* Same Block skin as every other content type — no special card. */}
      <Block className="max-w-xl">
        {images.length > 0 && (
          <div className={`flex flex-wrap justify-end gap-2 ${hasText ? "mb-2" : ""}`}>
            {images.map((a, i) => (
              <SentImage key={`${a.path}-${i}`} attachment={a} cwd={cwd} />
            ))}
          </div>
        )}
        {hasText && (
          <p className="m-0 whitespace-pre-wrap break-words text-[length:var(--font-size-prose)] leading-[var(--line-height-prose)] text-[var(--color-primary)]">
            {node.text}
          </p>
        )}
        {files.length > 0 && (
          <div className="mt-2 flex flex-wrap justify-end gap-1">
            {files.map((a, i) => (
              <FileRefChip key={`${a.path}-${i}`} path={a.path} kind={a.kind} />
            ))}
          </div>
        )}
      </Block>
      <MessageActions text={node.text} onRetry={onRetry} at={node.at} />
    </div>
  );
  },
  (a, b) => a.node === b.node,
);
