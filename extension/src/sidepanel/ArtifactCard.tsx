import { ExternalIcon } from "./Icons";
import { ImagePreview } from "./RichResultViewers";
import { safeLink } from "./safe-link";
import { isSafeRasterDataUrl } from "./a2ui/action";

export function ArtifactCard({
  title,
  kind,
  url,
  text,
  filename,
  caption,
}: {
  title?: string;
  kind?: string;
  url?: string;
  text?: string;
  filename?: string;
  caption?: string;
}) {
  const rawUrl = typeof url === "string" ? url.trim() : "";
  const safeHref = rawUrl ? safeLink(rawUrl) : undefined;
  const isInlineImg = rawUrl ? isSafeRasterDataUrl(rawUrl) : false;
  const label = title || filename || "아티팩트";
  return (
    <div className="a2ui-artifact-card">
      <div className="a2ui-artifact-head">
        <strong title={label}>{label}</strong>
        {kind && <span className="a2ui-badge">{kind}</span>}
      </div>
      {caption && <small className="muted">{caption}</small>}
      {isInlineImg && <ImagePreview src={rawUrl} alt={label} downloadName={filename || "artifact.png"} />}
      {typeof text === "string" && text && (
        <pre className="a2ui-artifact-text">{text.slice(0, 16_000)}{text.length > 16_000 ? "\n…" : ""}</pre>
      )}
      {!isInlineImg && safeHref && (
        <a className="a2ui-tab-link" href={safeHref} target="_blank" rel="noopener noreferrer">
          <ExternalIcon size={14} />
          <span className="a2ui-tab-link-text">
            <strong>{filename || "아티팩트 열기"}</strong>
            <small>{safeHref}</small>
          </span>
        </a>
      )}
    </div>
  );
}
