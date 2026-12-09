import { useState } from "react";
import type { FileAttachment } from "../../types/harness";

/** Queued attachment chips shared by the dock composer and the Welcome composer. */
export function AttachmentChips({
  attachments,
  onRemove,
}: {
  attachments: FileAttachment[];
  onRemove: (path: string) => void;
}) {
  if (!attachments.length) return null;
  return (
    <div className="flex flex-wrap gap-1 px-2.5 pt-2">
      {attachments.map((a) => (
        <AttachmentChip key={a.path} attachment={a} onRemove={() => onRemove(a.path)} />
      ))}
    </div>
  );
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i;

function toFileUrl(path: string): string {
  if (/^file:\/\//i.test(path)) return path;
  const slashed = path.replace(/\\/g, "/");
  const encoded = slashed
    .replace(/ /g, "%20")
    .replace(/#/g, "%23")
    .replace(/\?/g, "%3F");
  return encoded.startsWith("/") ? `file://${encoded}` : `file:///${encoded}`;
}

function AttachmentChip({
  attachment,
  onRemove,
}: {
  attachment: FileAttachment;
  onRemove: () => void;
}) {
  const isImage = IMAGE_EXT.test(attachment.path);
  const [thumbFailed, setThumbFailed] = useState(false);
  const showThumb = isImage && !thumbFailed;

  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-[var(--radius-chip)] border border-[var(--color-line)] bg-[var(--color-elevated)] py-0.5 pl-1 pr-1.5 font-code text-[length:var(--font-size-caption)] text-[var(--color-secondary)]"
      title={attachment.path}
    >
      {showThumb ? (
        <img
          src={toFileUrl(attachment.path)}
          alt=""
          className="h-6 w-6 shrink-0 rounded-[var(--radius-chip)] border border-[var(--color-line)] object-cover"
          onError={() => setThumbFailed(true)}
        />
      ) : null}
      <span className="max-w-40 truncate">@{attachment.name}</span>
      <button
        type="button"
        aria-label={`移除 ${attachment.name}`}
        onClick={onRemove}
        className="shrink-0 text-[var(--color-muted)] transition-colors hover:text-[var(--color-danger)]"
      >
        ×
      </button>
    </span>
  );
}
