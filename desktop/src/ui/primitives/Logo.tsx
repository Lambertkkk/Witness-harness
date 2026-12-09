import { cn } from "../../lib/cn";

/**
 * L1 Logo — the Witness mark candidates.
 *
 * All variants are geometric, single-colour (`currentColor` — the caller
 * picks the token) and drawn on a 32 grid so they read at both the 20px
 * sidebar size and the 44px welcome size. The aperture variant was chosen
 * by the user on 2026-12-09 and is the default everywhere; the remaining
 * candidates stay available on the /__logo review page.
 */
export type LogoVariant = "aperture" | "lens" | "w" | "spark" | "almond" | "orbit";

function Aperture() {
  return (
    <>
      <circle cx="16" cy="16" r="12.5" />
      <path d="M23.5 16 L19.75 22.49 L12.25 22.49 L8.5 16 L12.25 9.51 L19.75 9.51 Z" />
      <path d="M23.5 16 L22.25 26.83 M19.75 22.49 L9.75 26.83 M12.25 22.49 L3.5 16 M8.5 16 L9.75 5.17 M12.25 9.51 L22.25 5.17 M19.75 9.51 L28.5 16" />
    </>
  );
}

function Lens() {
  return (
    <>
      <circle cx="16" cy="16" r="12.5" />
      <circle cx="16" cy="16" r="7" strokeOpacity="0.55" />
      <circle cx="16" cy="16" r="2.6" fill="currentColor" stroke="none" />
    </>
  );
}

function WMark() {
  return (
    <>
      <path
        d="M6.5 9 L11 23 L16 12.5 L21 23 L25.5 9"
        strokeWidth="2.4"
      />
      <circle cx="16" cy="7" r="1.9" fill="currentColor" stroke="none" />
    </>
  );
}

function Spark() {
  return (
    <path
      fill="currentColor"
      stroke="none"
      d="M16 3 C17.2 10.5 21.5 14.8 29 16 C21.5 17.2 17.2 21.5 16 29 C14.8 21.5 10.5 17.2 3 16 C10.5 14.8 14.8 10.5 16 3 Z"
    />
  );
}

function Almond() {
  return (
    <>
      <path d="M3 16 C8 8.5 24 8.5 29 16 C24 23.5 8 23.5 3 16 Z" />
      <circle cx="16" cy="16" r="5.5" />
      <circle cx="16" cy="16" r="2.1" fill="currentColor" stroke="none" />
    </>
  );
}

function Orbit() {
  return (
    <>
      <path d="M16 4.5 A11.5 11.5 0 0 1 27.32 18" />
      <path d="M25.96 21.75 A11.5 11.5 0 0 1 8.61 24.81" />
      <path d="M6.04 21.75 A11.5 11.5 0 0 1 12.07 5.19" />
      <circle cx="16" cy="16" r="2.6" fill="currentColor" stroke="none" />
    </>
  );
}

const VARIANTS: Record<LogoVariant, () => React.ReactNode> = {
  aperture: Aperture,
  lens: Lens,
  w: WMark,
  spark: Spark,
  almond: Almond,
  orbit: Orbit,
};

export function Logo({
  className,
  variant = "aperture",
}: {
  className?: string;
  variant?: LogoVariant;
}) {
  const Glyph = VARIANTS[variant];
  return (
    <svg
      viewBox="0 0 32 32"
      className={cn("shrink-0", className)}
      aria-hidden
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Glyph />
    </svg>
  );
}
