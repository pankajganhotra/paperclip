import type { SVGProps } from "react";
import { BRAND } from "@paperclipai/shared";

interface PaperclipLockupProps extends Omit<SVGProps<SVGSVGElement>, "children"> {
  decorative?: boolean;
  title?: string;
}

// File and export names stay "Paperclip*" so upstream merges keep working; the artwork is TVC.
const FONT = "Inter, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";

/** TVC lockup: red tile plus wordmark. Size with a height class (`h-5 w-auto`). */
export function PaperclipLockup({ decorative = false, title = BRAND.name, className, ...rest }: PaperclipLockupProps) {
  return (
    <svg
      {...rest}
      className={className}
      viewBox="0 0 84 27"
      role={decorative ? undefined : "img"}
      aria-hidden={decorative ? true : undefined}
      aria-label={decorative ? undefined : title}
      focusable="false"
    >
      <rect width="27" height="27" rx="6" fill={BRAND.accentColor} />
      <text x="13.5" y="19" textAnchor="middle" fontFamily={FONT} fontWeight="800" fontSize="15" fill="#fafafa">T</text>
      <text x="34" y="21" fontFamily={FONT} fontWeight="800" fontSize="21" letterSpacing="1" fill="currentColor">TVC</text>
    </svg>
  );
}

/** The mark alone: red tile with a T. */
export function PaperclipMark({ decorative = false, title = BRAND.name, className, ...rest }: PaperclipLockupProps) {
  return (
    <svg
      {...rest}
      className={className}
      viewBox="0 0 27 27"
      role={decorative ? undefined : "img"}
      aria-hidden={decorative ? true : undefined}
      aria-label={decorative ? undefined : title}
      focusable="false"
    >
      <rect width="27" height="27" rx="6" fill={BRAND.accentColor} />
      <text x="13.5" y="19" textAnchor="middle" fontFamily={FONT} fontWeight="800" fontSize="15" fill="#fafafa">T</text>
    </svg>
  );
}
